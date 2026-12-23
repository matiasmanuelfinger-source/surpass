import {
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Body,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { ACTIVATION_TTL_HOURS, hashActivationToken, newActivationToken } from '../auth/activation';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { blankAsNull, documentNumber, optionalText } from '../common/fields';
import { isoDate } from '../registry/registry.controller';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { linkIsCurrent, orderByKind, requireLot } from '../guard/guard-data';

const addMemberSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  documentNumber: documentNumber.nullish().transform((v) => v ?? null),
  phone: optionalText(40),
  kind: z.enum(['cohabitant', 'employee']),
});
// Lo que el titular corrige de alguien de su grupo: solo cambia lo que llega.
const updateMemberSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120).optional(),
    documentNumber: blankAsNull(documentNumber),
    phone: optionalText(40),
    birthDate: blankAsNull(isoDate),
  })
  .strict();
const MEMBER_FIELDS = { fullName: 'full_name', documentNumber: 'document_number', phone: 'phone', birthDate: 'birth_date' };
const permanentGrantSchema = z.object({ allowed: z.boolean() }).strict();
const portalAccessSchema = z.object({ email: z.string().trim().email().max(254) });

const NOT_HEAD = 'Solo el propietario o el inquilino de la UF arma su grupo familiar.';
const NOT_MEMBER = 'Esa persona no está en tu grupo familiar.';
const ALREADY_REGISTERED = 'Esa persona ya figura en el padrón del barrio. Pedile a la administración que la sume a tu UF.';
const EMAIL_TAKEN = 'Ese correo ya tiene cuenta en SurPass. Pedile a la administración que le dé el acceso.';

/** Vínculo del titular que arma el grupo: un propietario o un inquilino vigente de la UF. */
interface Head {
  linkId: string;
  kind: 'owner' | 'tenant';
}

interface MemberRow {
  linkId: string;
  personId: string;
  fullName: string;
  documentNumber: string | null;
  phone: string | null;
  birthDate: string | null;
  kind: 'cohabitant' | 'employee';
  addedBy: string;
  /** El propietario lo habilitó a crear autorizaciones permanentes. */
  mayAuthorizePermanent: boolean;
  portal: { state: 'none' | 'pending' | 'active'; userId: string | null };
}

/**
 * Miembros del grupo del mismo lado que el titular. Los dos propietarios de una UF comparten el
 * grupo; del lado del inquilino, solo el de los contratos que rigen hoy (el grupo de un inquilino
 * anterior ya no se ve).
 */
const MEMBERS_SELECT = `
  select m.id as "linkId", p.id as "personId", p.full_name as "fullName", p.document_number as "documentNumber",
         p.phone, to_char(p.birth_date, 'YYYY-MM-DD') as "birthDate", m.kind, hp.full_name as "addedBy",
         m.may_authorize_permanent as "mayAuthorizePermanent",
         json_build_object('state', case when p.user_id is null then 'none'
                                         when u.password_hash is null then 'pending' else 'active' end,
                           'userId', p.user_id) as portal
    from lot_links m
    join persons p on p.id = m.person_id
    join lot_links h on h.id = m.household_link_id
    join persons hp on hp.id = h.person_id
    left join users u on u.id = p.user_id
   where m.lot_id = $1 and h.kind = $2 and ${linkIsCurrent('h')}`;

/**
 * Grupo familiar de la UF, desde el portal. El titular suma a su familia (convivientes) y al
 * personal de la casa, los quita y le da acceso al portal a su familia. Cada uno queda con un
 * vínculo que apunta al del titular: así el grupo del inquilino dura lo que dura su contrato.
 */
@Controller('communities/:communityId/lots/:lotId/household')
export class HouseholdController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assert(user, 'household.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      const { rows } = await tx.query<MemberRow>(
        `${MEMBERS_SELECT} order by m.kind = 'employee', lower(p.full_name), m.id`,
        [lotId, head.kind],
      );
      return { members: rows };
    });
  }

  @Post()
  async add(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'household.manage', communityId);
    const input = parseBody(addMemberSchema, body);
    return this.write(communityId, ALREADY_REGISTERED, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      if (input.documentNumber) {
        const known = await tx.query('select 1 from persons where document_number = $1', [input.documentNumber]);
        if (known.rows[0]) throw new ConflictException(ALREADY_REGISTERED);
      }
      const person = await tx.query<{ id: string }>(
        `insert into persons (community_id, full_name, document_number, phone) values ($1, $2, $3, $4) returning id`,
        [communityId, input.fullName, input.documentNumber, input.phone],
      );
      const link = await tx.query<{ id: string }>(
        `insert into lot_links (community_id, lot_id, person_id, kind, household_link_id)
         values ($1, $2, $3, $4, $5) returning id`,
        [communityId, lotId, person.rows[0].id, input.kind, head.linkId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'household.member_add',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: person.rows[0].id, kind: input.kind },
      });
      return this.member(tx, lotId, head, link.rows[0].id);
    });
  }

  /**
   * El titular corrige los datos de alguien de su grupo. El documento lo carga si faltaba; uno ya
   * cargado, o alguien que figura también en otra UF, lo corrige la administración.
   */
  @Patch(':linkId')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'household.manage', communityId);
    const input = parseBody(updateMemberSchema, body) as Record<string, unknown>;
    const fields = (Object.keys(MEMBER_FIELDS) as (keyof typeof MEMBER_FIELDS)[]).filter(
      (field) => typeof body === 'object' && body !== null && field in body,
    );
    if (fields.length === 0) throw new BadRequestException('Indicá al menos un dato para cambiar');
    return this.write(communityId, ALREADY_REGISTERED, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      const member = await this.member(tx, lotId, head, linkId);
      const elsewhere = await tx.query('select 1 from lot_links where person_id = $1 and lot_id <> $2', [
        member.personId,
        lotId,
      ]);
      if (elsewhere.rows[0]) {
        throw new ConflictException('Esa persona figura también en otra UF: sus datos los corrige la administración.');
      }
      if (fields.includes('documentNumber') && member.documentNumber && input.documentNumber !== member.documentNumber) {
        throw new ConflictException('El documento ya cargado lo corrige la administración.');
      }
      const params: unknown[] = [member.personId];
      const sets = fields.map((f) => `${MEMBER_FIELDS[f]} = $${params.push(input[f] ?? null)}`).join(', ');
      await tx.query(`update persons set ${sets} where id = $1`, params);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'household.member_update',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: member.personId, fields },
      });
      return this.member(tx, lotId, head, linkId);
    });
  }

  /** El propietario habilita (o deja de habilitar) a un familiar a crear autorizaciones permanentes. */
  @Put(':linkId/permanent-authorizations')
  async setPermanentGrant(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'household.manage', communityId);
    const { allowed } = parseBody(permanentGrantSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      if (head.kind !== 'owner') {
        throw new ForbiddenException('Las autorizaciones permanentes las habilita el propietario.');
      }
      const member = await this.member(tx, lotId, head, linkId);
      if (member.kind !== 'cohabitant') {
        throw new ConflictException('Las autorizaciones permanentes se habilitan a la familia, no al personal de la casa.');
      }
      await tx.query('update lot_links set may_authorize_permanent = $2 where id = $1', [linkId, allowed]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'household.permanent_grant',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: member.personId, allowed },
      });
      return this.member(tx, lotId, head, linkId);
    });
  }

  @Delete(':linkId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ): Promise<void> {
    await this.access.assert(user, 'household.manage', communityId);
    await this.db.withCommunity(communityId, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      const member = await this.member(tx, lotId, head, linkId);
      await tx.query('delete from lot_links where id = $1', [linkId]);
      // Sin otro vínculo de conviviente, su cuenta deja de tener el rol: no queda un portal vacío.
      if (member.portal.userId) {
        await tx.query(
          `delete from role_assignments
            where user_id = $1 and role = 'cohabitant' and community_id = $2
              and not exists (select 1 from lot_links k where k.person_id = $3 and k.kind = 'cohabitant')`,
          [member.portal.userId, communityId, member.personId],
        );
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'household.member_remove',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: member.personId, kind: member.kind },
      });
    });
  }

  /** Crea la cuenta de un familiar y devuelve su enlace de activación, que el titular le hace llegar. */
  @Post(':linkId/portal-access')
  async portalAccess(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'household.manage', communityId);
    const { email } = parseBody(portalAccessSchema, body);
    return this.write(communityId, EMAIL_TAKEN, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      const member = await this.member(tx, lotId, head, linkId);
      if (member.kind !== 'cohabitant') {
        throw new ConflictException('El portal es para la familia. El personal de la casa entra con una autorización.');
      }
      if (member.portal.userId) throw new ConflictException('Esa persona ya tiene acceso al portal.');
      const taken = await tx.query('select 1 from users where lower(email) = lower($1)', [email]);
      if (taken.rows[0]) throw new ConflictException(EMAIL_TAKEN);

      const account = await tx.query<{ id: string; email: string }>(
        'insert into users (email, full_name) values ($1, $2) returning id, email',
        [email, member.fullName],
      );
      const userId = account.rows[0].id;
      await tx.query('update persons set user_id = $2, email = coalesce(email, $3) where id = $1', [
        member.personId,
        userId,
        email,
      ]);
      await tx.query(
        `insert into role_assignments (user_id, role, scope, community_id) values ($1, 'cohabitant', 'community', $2)`,
        [userId, communityId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'household.portal_access',
        entity: 'user',
        entityId: userId,
        detail: { personId: member.personId },
      });
      return { userId, email: account.rows[0].email, ...(await this.activationLink(tx, user, userId)) };
    });
  }

  /** Enlace nuevo para un familiar que todavía no activó su cuenta. */
  @Post(':linkId/activation-link')
  async newActivationLink(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ) {
    await this.access.assert(user, 'household.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const head = await this.requireHead(tx, user, lotId);
      const member = await this.member(tx, lotId, head, linkId);
      const userId = member.portal.userId;
      if (!userId) throw new ConflictException('Esa persona todavía no tiene acceso al portal.');
      if (member.portal.state === 'active') throw new ConflictException('Esa cuenta ya está activada.');
      // El titular solo reabre cuentas que no tienen más que este rol en este barrio.
      const roles = await tx.query<{ role: string; community_id: string | null }>(
        'select role, community_id from role_assignments where user_id = $1',
        [userId],
      );
      if (roles.rows.some((r) => r.role !== 'cohabitant' || r.community_id !== communityId)) {
        throw new ConflictException('Esa persona tiene otros roles en SurPass. Pedile el enlace a la administración.');
      }
      const link = await this.activationLink(tx, user, userId);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'household.activation_link',
        entity: 'user',
        entityId: userId,
        detail: { personId: member.personId },
      });
      return link;
    });
  }

  // ---- Ayudas ----

  private async requireHead(tx: Tx, user: AuthUser, lotId: string): Promise<Head> {
    await requireLot(tx, lotId);
    const { rows } = await tx.query<Head>(
      `select k.id as "linkId", k.kind
         from persons p join lot_links k on k.person_id = p.id
        where p.user_id = $1 and k.lot_id = $2 and k.kind in ('owner', 'tenant') and ${linkIsCurrent('k')}
        order by ${orderByKind('k')} limit 1`,
      [user.id, lotId],
    );
    if (!rows[0]) throw new ForbiddenException(NOT_HEAD);
    return rows[0];
  }

  private async member(tx: Tx, lotId: string, head: Head, linkId: string): Promise<MemberRow> {
    const { rows } = await tx.query<MemberRow>(`${MEMBERS_SELECT} and m.id = $3`, [lotId, head.kind, linkId]);
    if (!rows[0]) throw new NotFoundException(NOT_MEMBER);
    return rows[0];
  }

  private async activationLink(tx: Tx, user: AuthUser, userId: string) {
    const token = newActivationToken();
    await tx.query(`delete from account_activations where user_id = $1 and used_at is null`, [userId]);
    const { rows } = await tx.query<{ expires_at: Date }>(
      `insert into account_activations (user_id, token_hash, created_by, expires_at)
       values ($1, $2, $3, now() + make_interval(hours => $4)) returning expires_at`,
      [userId, hashActivationToken(token), user.id, ACTIVATION_TTL_HOURS],
    );
    return { token, expiresAt: rows[0].expires_at.toISOString() };
  }

  private async write<T>(communityId: string, conflictMessage: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withCommunity(communityId, fn);
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(conflictMessage);
      throw err;
    }
  }
}
