import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { curfewTime } from '../platform/access-rules';
import {
  AUTHORIZATION_SELECT,
  AuthorizationRow,
  CommunityRules,
  LIVE_STATES,
  communityRules,
  stateOf,
} from './authorization-data';

const revokeSchema = z
  .object({
    reason: z
      .string({ message: 'Escribí por qué la anulás.' })
      .trim()
      .min(1, 'Escribí por qué la anulás.')
      .max(300, 'El motivo puede tener hasta 300 letras.'),
  })
  .strict();
const curfewSchema = z.object({ curfewTime }).strict();

/** Hasta cuántas se muestran: las más nuevas primero. */
const LIMIT = 300;

/**
 * Invitaciones del barrio: las de todas las UF, para la administración, su personal y el jefe de
 * seguridad. La administración y el jefe de seguridad anulan una con motivo (el vecino ve quién y
 * por qué) y le ponen una hora propia de toque de queda, que manda sobre las demás.
 */
@Controller('communities/:communityId')
export class CommunityInvitationsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /**
   * Las vigentes (que todavía pueden servir), o todas con `estado=todas`. `q` busca por nombre o
   * documento del invitado, o por la UF.
   */
  @Get('authorizations')
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query('q') q?: string,
    @Query('estado') estado?: string,
  ) {
    await this.access.assert(user, 'invitations.view_all', communityId);
    const search = (q ?? '').trim().slice(0, 80);
    const all = estado === 'todas';
    return this.db.withCommunity(communityId, async (tx) => {
      const rules = await communityRules(tx, communityId);
      const { rows } = await tx.query<AuthorizationRow>(
        `${AUTHORIZATION_SELECT}
          where ($1 = '' or a.guest_name ilike '%' || $1 || '%' or a.guest_document like $1 || '%' or l.code ilike $1)
            and ($2 or (a.revoked_at is null and (a.valid_until is null or a.valid_until >= current_date - 1)))
          order by a.created_at desc, a.id limit ${LIMIT}`,
        [search, all],
      );
      const items = rows.map((row) => view(row, rules));
      return all ? items : items.filter((item) => LIVE_STATES.includes(item.state));
    });
  }

  /** La anula con motivo: el QR y el enlace dejan de valer al instante. */
  @Post('authorizations/:authorizationId/administration-revoke')
  @HttpCode(201)
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('authorizationId', ParseUUIDPipe) authorizationId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'invitations.manage', communityId);
    const { reason } = parseBody(revokeSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const current = await locked(tx, authorizationId);
      if (current.revoked) throw new ConflictException('Esa autorización ya estaba anulada.');
      await tx.query(
        'update authorizations set revoked_at = now(), revoked_by_user_id = $2, revoke_reason = $3 where id = $1',
        [authorizationId, user.id, reason],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'authorization.revoke',
        entity: 'authorization',
        entityId: authorizationId,
        detail: { lotId: current.lotId, byAdministration: true, reason },
      });
      return byId(tx, communityId, authorizationId);
    });
  }

  /** Hora propia de toque de queda para esta invitación; vacía se la saca. */
  @Put('authorizations/:authorizationId/curfew')
  async curfew(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('authorizationId', ParseUUIDPipe) authorizationId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'invitations.manage', communityId);
    const input = parseBody(curfewSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const current = await locked(tx, authorizationId);
      if (current.revoked) throw new ConflictException('Esa autorización está anulada.');
      await tx.query('update authorizations set curfew_time = $2::time where id = $1', [authorizationId, input.curfewTime]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'authorization.curfew',
        entity: 'authorization',
        entityId: authorizationId,
        detail: { lotId: current.lotId, curfewTime: input.curfewTime },
      });
      return byId(tx, communityId, authorizationId);
    });
  }
}

async function locked(tx: Tx, id: string): Promise<{ lotId: string; revoked: boolean }> {
  const { rows } = await tx.query<{ lotId: string; revoked: boolean }>(
    'select lot_id as "lotId", revoked_at is not null as revoked from authorizations where id = $1 for update',
    [id],
  );
  if (!rows[0]) throw new NotFoundException('La autorización no existe en este barrio.');
  return rows[0];
}

async function byId(tx: Tx, communityId: string, id: string) {
  const { rows } = await tx.query<AuthorizationRow>(`${AUTHORIZATION_SELECT} where a.id = $1`, [id]);
  return view(rows[0], await communityRules(tx, communityId));
}

/** Lo que ve la administración: todo lo de la invitación, sin el enlace del invitado. */
function view(row: AuthorizationRow, rules: CommunityRules) {
  return {
    id: row.id,
    lotId: row.lotId,
    lotCode: row.lotCode,
    kind: row.kind,
    category: row.category,
    guestName: row.guestName,
    guestDocument: row.guestDocument,
    plate: row.plate,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    weekdays: row.weekdays,
    timeFrom: row.timeFrom,
    timeUntil: row.timeUntil,
    createdByName: row.createdByName,
    channel: row.channel,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    revokedByName: row.revokedByName,
    revokeReason: row.revokeReason,
    curfewTime: row.curfewTime,
    hostCurrent: row.hostCurrent,
    state: stateOf(row, rules),
    uses: row.uses,
    lastEntryAt: row.lastEntryAt,
    insideSince: row.inside?.since ?? null,
  };
}
