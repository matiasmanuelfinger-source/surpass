import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { ACTIONS, adjustmentsOf, can, scopeOfRole } from '../authz/permissions';
import { PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database } from '../db/database';

const createCommunitySchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['barrio', 'country', 'club']).default('barrio'),
  organizationId: z.string().uuid().nullish(),
});

const createGateSchema = z.object({ name: z.string().trim().min(1).max(80) });

const createPostSchema = z.object({ name: z.string().trim().min(1).max(80) });

// Renombrar, dar de baja o reactivar. Llega al menos uno de los dos datos.
const updatePlaceSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), active: z.boolean().optional() })
  .strict()
  .refine((v) => v.name !== undefined || v.active !== undefined, { message: 'Indicá al menos un dato para cambiar' });

const GATE_NOT_FOUND = 'El acceso no existe en este barrio';
const POST_NOT_FOUND = 'El puesto no existe en este barrio';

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
        // Una copia sin barrio, para que el alta se vea también en la auditoría de la plataforma.
        // Fuera del barrio: la seguridad por fila solo deja escribir sin barrio así.
        await tx.query("select set_config('app.community_id', '', true)");
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId: null,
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
    const { rows } = await this.db.query<
      CommunityRow & {
        brand_color: string | null;
        accent_color: string | null;
        logo_version: string | null;
        permissions: unknown;
      }
    >(
      `select id, name, kind, organization_id, brand_color, accent_color, logo_version,
              settings->'permissions' as permissions from communities
        where $1::boolean or id = any($2::uuid[]) or organization_id = any($3::uuid[])
        order by name`,
      [everything, communityIds, organizationIds],
    );
    // Cada barrio va con lo que este usuario puede hacer ahí, para que las pantallas muestren
    // solo lo que corresponde. La autorización real se sigue verificando en cada ruta.
    return rows.map((row) => ({
      ...toCommunity(row),
      // La marca del barrio, para pintar el panel; sin nada, el panel usa la de SurPass.
      brand: {
        color: row.brand_color,
        accent: row.accent_color,
        logoVersion: row.logo_version === null ? null : Number(row.logo_version),
      },
      actions: ACTIONS.filter(
        (action) =>
          action !== 'platform.manage' &&
          can(user.assignments, action, {
            communityId: row.id,
            organizationId: row.organization_id,
            adjustments: adjustmentsOf(row.permissions),
          }),
      ),
    }));
  }

  @Get(':communityId/gates')
  async listGates(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ id: string; name: string; active: boolean }>(
        'select id, name, retired_at is null as active from gates order by name',
      );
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
          'insert into gates (community_id, name) values ($1, $2) returning id, name, true as active',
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

  @Get(':communityId/guard-posts')
  async listGuardPosts(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ id: string; name: string; gateId: string; active: boolean }>(
        `select p.id, p.name, p.gate_id as "gateId", p.retired_at is null as active
           from guard_posts p join gates g on g.id = p.gate_id
          order by g.name, p.name`,
      );
      return rows;
    });
  }

  @Post(':communityId/gates/:gateId/posts')
  async createGuardPost(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('gateId', ParseUUIDPipe) gateId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'community.configure', communityId);
    const { name } = parseBody(createPostSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const gate = await tx.query<{ active: boolean }>('select retired_at is null as active from gates where id = $1', [gateId]);
        if (!gate.rows[0]) throw new NotFoundException(GATE_NOT_FOUND);
        if (!gate.rows[0].active) throw new ConflictException('Ese acceso está dado de baja. Reactivalo para agregarle puestos.');
        const { rows } = await tx.query<{ id: string; name: string; gateId: string }>(
          'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id, name, gate_id as "gateId", true as active',
          [communityId, gateId, name],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'guard_post.create',
          entity: 'guard_post',
          entityId: rows[0].id,
          detail: { name, gateId },
        });
        return rows[0];
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ya existe un puesto con ese nombre en ese acceso');
      throw err;
    }
  }

  /** Renombra un acceso, lo da de baja o lo reactiva. No se borra: su historia apunta a él. */
  @Patch(':communityId/gates/:gateId')
  async updateGate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('gateId', ParseUUIDPipe) gateId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'community.configure', communityId);
    const input = parseBody(updatePlaceSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const found = await tx.query('select 1 from gates where id = $1 for update', [gateId]);
        if (!found.rows[0]) throw new NotFoundException(GATE_NOT_FOUND);
        if (input.active === false) {
          const open = await tx.query('select 1 from guard_posts where gate_id = $1 and retired_at is null limit 1', [gateId]);
          if (open.rows[0]) throw new ConflictException('Ese acceso tiene puestos activos. Dalos de baja primero.');
        }
        const { rows } = await tx.query<{ id: string; name: string; active: boolean }>(
          `update gates
              set name = coalesce($2, name),
                  retired_at = case when $3::boolean is null then retired_at when $3 then null else coalesce(retired_at, now()) end
            where id = $1 returning id, name, retired_at is null as active`,
          [gateId, input.name ?? null, input.active ?? null],
        );
        await writeAudit(tx, { actorUserId: user.id, communityId, action: 'gate.update', entity: 'gate', entityId: gateId, detail: input });
        return rows[0];
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ya existe un acceso con ese nombre');
      throw err;
    }
  }

  /** Renombra un puesto, lo da de baja o lo reactiva. Dado de baja, la guardia ya no lo puede tomar. */
  @Patch(':communityId/guard-posts/:postId')
  async updateGuardPost(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'community.configure', communityId);
    const input = parseBody(updatePlaceSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const found = await tx.query<{ gate_active: boolean }>(
          `select g.retired_at is null as gate_active
             from guard_posts p join gates g on g.id = p.gate_id where p.id = $1 for update of p`,
          [postId],
        );
        if (!found.rows[0]) throw new NotFoundException(POST_NOT_FOUND);
        if (input.active === false) {
          const onDuty = await tx.query('select 1 from shifts where guard_post_id = $1 and ended_at is null limit 1', [postId]);
          if (onDuty.rows[0]) {
            throw new ConflictException('Hay un guardia de turno en ese puesto. Tiene que cerrar el turno antes de darlo de baja.');
          }
        }
        if (input.active === true && !found.rows[0].gate_active) {
          throw new ConflictException('El acceso de ese puesto está dado de baja. Reactivá primero el acceso.');
        }
        const { rows } = await tx.query<{ id: string; name: string; gateId: string; active: boolean }>(
          `update guard_posts
              set name = coalesce($2, name),
                  retired_at = case when $3::boolean is null then retired_at when $3 then null else coalesce(retired_at, now()) end
            where id = $1 returning id, name, gate_id as "gateId", retired_at is null as active`,
          [postId, input.name ?? null, input.active ?? null],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'guard_post.update',
          entity: 'guard_post',
          entityId: postId,
          detail: input,
        });
        return rows[0];
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ya existe un puesto con ese nombre en ese acceso');
      throw err;
    }
  }
}
