import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { ROLES, Role, scopeOfRole } from '../authz/permissions';
import { PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database } from '../db/database';

const createCommunitySchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['barrio', 'country', 'club']).default('barrio'),
  organizationId: z.string().uuid().nullish(),
});

const createGateSchema = z.object({ name: z.string().trim().min(1).max(80) });

const addMemberSchema = z.object({
  email: z.string().trim().email().max(254),
  fullName: z.string().trim().min(1).max(120),
  role: z.enum(ROLES),
});

/** Roles que puede dar quien solo tiene permiso para gestionar guardias. */
const GUARD_ROLES: readonly Role[] = ['guard', 'patrol_guard', 'shift_supervisor'];

interface CommunityRow {
  id: string;
  name: string;
  kind: string;
  organization_id: string | null;
}

const toCommunity = (r: CommunityRow) => ({ id: r.id, name: r.name, kind: r.kind, organizationId: r.organization_id });

@Controller('communities')
export class CommunitiesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    this.access.assertPlatform(user, 'platform.manage');
    const input = parseBody(createCommunitySchema, body);
    try {
      return await this.db.transaction(async (tx) => {
        const { rows } = await tx.query<CommunityRow>(
          'insert into communities (name, kind, organization_id) values ($1, $2, $3) returning id, name, kind, organization_id',
          [input.name, input.kind, input.organizationId ?? null],
        );
        await tx.query("select set_config('app.community_id', $1, true)", [rows[0].id]);
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId: rows[0].id,
          action: 'community.create',
          entity: 'community',
          entityId: rows[0].id,
          detail: { name: input.name, kind: input.kind },
        });
        return toCommunity(rows[0]);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) throw new BadRequestException('La organización no existe');
      throw err;
    }
  }

  /** Barrios que el usuario alcanza con alguna de sus asignaciones. */
  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const valid = user.assignments.filter((a) => a.scope === scopeOfRole(a.role));
    const everything = valid.some((a) => a.scope === 'platform');
    const organizationIds = valid.filter((a) => a.scope === 'organization').map((a) => a.organizationId);
    const communityIds = valid.filter((a) => a.scope === 'community').map((a) => a.communityId);
    const { rows } = await this.db.query<CommunityRow>(
      `select id, name, kind, organization_id from communities
        where $1::boolean or id = any($2::uuid[]) or organization_id = any($3::uuid[])
        order by name`,
      [everything, communityIds, organizationIds],
    );
    return rows.map(toCommunity);
  }

  @Get(':communityId/gates')
  async listGates(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ id: string; name: string }>('select id, name from gates order by name');
      return rows;
    });
  }

  @Post(':communityId/gates')
  async createGate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'community.configure', communityId);
    const { name } = parseBody(createGateSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const { rows } = await tx.query<{ id: string; name: string }>(
          'insert into gates (community_id, name) values ($1, $2) returning id, name',
          [communityId, name],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'gate.create',
          entity: 'gate',
          entityId: rows[0].id,
          detail: { name },
        });
        return rows[0];
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ya existe un acceso con ese nombre');
      throw err;
    }
  }

  @Get(':communityId/members')
  async listMembers(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, ['users.manage', 'users.manage_guards'], communityId);
    const { rows } = await this.db.query<{ user_id: string; email: string; full_name: string; role: Role }>(
      `select u.id as user_id, u.email, u.full_name, ra.role
         from role_assignments ra join users u on u.id = ra.user_id
        where ra.community_id = $1
        order by u.email, ra.role`,
      [communityId],
    );
    return rows.map((r) => ({ userId: r.user_id, email: r.email, fullName: r.full_name, role: r.role }));
  }

  /** Da un rol del barrio a una persona. Si el correo no tiene usuario, lo crea sin contraseña. */
  @Post(':communityId/members')
  async addMember(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    const granted = await this.access.assertAny(user, ['users.manage', 'users.manage_guards'], communityId);
    const input = parseBody(addMemberSchema, body);
    if (scopeOfRole(input.role) !== 'community') {
      throw new BadRequestException('Ese rol no se asigna dentro de un barrio');
    }
    if (!granted.has('users.manage') && !GUARD_ROLES.includes(input.role)) {
      throw new ForbiddenException('Solo podés dar de alta personal de guardia');
    }
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const existing = await tx.query<{ id: string; email: string }>(
          'select id, email from users where lower(email) = lower($1)',
          [input.email],
        );
        const member =
          existing.rows[0] ??
          (
            await tx.query<{ id: string; email: string }>(
              'insert into users (email, full_name) values ($1, $2) returning id, email',
              [input.email, input.fullName],
            )
          ).rows[0];
        await tx.query(
          "insert into role_assignments (user_id, role, scope, community_id) values ($1, $2, 'community', $3)",
          [member.id, input.role, communityId],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'member.add',
          entity: 'user',
          entityId: member.id,
          detail: { role: input.role },
        });
        return { userId: member.id, email: member.email, role: input.role };
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Esa persona ya tiene ese rol en el barrio');
      throw err;
    }
  }
}
