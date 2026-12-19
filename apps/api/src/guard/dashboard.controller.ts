import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import {
  AUTHORIZATION_SELECT,
  AuthorizationRow,
  LIVE_STATES,
  communityRules,
  stateOf,
  toGuardView,
} from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { blankAsNull, documentNumber, optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { curfewRulesOf } from '../platform/access-rules';
import {
  RESIDENT_KINDS,
  TODAY,
  VISITOR_CATEGORIES,
  linkIsCurrent,
  orderByKind,
  requireActiveLot,
  requireOpenShift,
} from './guard-data';

const expectedQuery = z.object({ lotId: z.string().uuid('UF inválida').optional() });
const authorizersQuery = z.object({ q: z.string().trim().max(120).default('') });

const phoneInvitationSchema = z
  .object({
    lotId: z.string().uuid(),
    // Residente vigente de la UF que llamó al puesto para avisar.
    calledByPersonId: z.string().uuid(),
    guestName: z.string().trim().min(1, 'Escribí el nombre de quien viene').max(120),
    guestDocument: blankAsNull(documentNumber),
    plate: blankAsNull(plate),
    category: z.enum(VISITOR_CATEGORIES).default('visit'),
    companions: z.number().int().min(0).max(50).default(0),
    notes: optionalText(300),
  })
  .strict();

const LIMIT = 300;

/**
 * Lo que el tablero del puesto necesita además de la búsqueda: a quién se espera hoy, y la
 * invitación de un día que la guardia carga cuando un vecino llama para avisar que viene alguien.
 */
@Controller('communities/:communityId/guard')
export class GuardDashboardController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** Desde qué hora no puede seguir adentro cada tipo de visita, para avisar antes de registrar. */
  @Get('curfew')
  async curfew(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ settings: unknown }>('select settings from communities where id = $1', [communityId]);
      return curfewRulesOf(rows[0]?.settings);
    });
  }

  /**
   * Quién puede autorizar una visita: residentes vigentes de una UF activa, buscados por nombre, por
   * UF o por teléfono (escrito con o sin guiones). Es el primer paso para cargar el aviso de un vecino.
   */
  @Get('authorizers')
  async authorizers(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { q } = parseBody(authorizersQuery, query);
    if (q === '') return [];
    const digits = q.replace(/\D/g, '');
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ lotCode: string; fullName: string }>(
        `select distinct on (l.code, p.id) p.id as "personId", p.full_name as "fullName", p.phone, k.kind,
                l.id as "lotId", l.code as "lotCode"
           from lot_links k
           join persons p on p.id = k.person_id
           join lots l on l.id = k.lot_id
          where l.retired_at is null and k.kind = any ($1::text[]) and ${linkIsCurrent('k')}
            and (   position(search_text($2) in search_text(p.full_name)) > 0
                 or search_text(l.code) = search_text($2)
                 or (length($3) >= 4 and regexp_replace(coalesce(p.phone, ''), '\\D', '', 'g') like '%' || $3 || '%'))
          order by l.code, p.id, ${orderByKind('k')}
          limit 20`,
        [RESIDENT_KINDS, q, digits],
      );
      const collator = new Intl.Collator('es', { numeric: true });
      return rows.sort((x, y) => collator.compare(x.lotCode, y.lotCode) || collator.compare(x.fullName, y.fullName));
    });
  }

  /**
   * Invitaciones que sirven hoy: las de un día de hoy, los rangos que incluyen hoy y las permanentes
   * de este día de la semana. No van las anuladas, las ya usadas ni las de quien dejó de ser residente.
   */
  @Get('expected')
  async expected(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { lotId } = parseBody(expectedQuery, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<AuthorizationRow>(
        `${AUTHORIZATION_SELECT}
          where a.revoked_at is null
            and a.valid_from <= ${TODAY} and (a.valid_until is null or a.valid_until >= ${TODAY})
            and (a.kind <> 'permanent' or extract(isodow from ${TODAY})::smallint = any (a.weekdays))
            and ($1::uuid is null or a.lot_id = $1)
          order by a.created_at desc, a.id
          limit ${LIMIT}`,
        [lotId ?? null],
      );
      const rules = await communityRules(tx, communityId);
      const collator = new Intl.Collator('es', { numeric: true });
      return rows
        .map((row) => toGuardView(row, stateOf(row, rules)))
        .filter((a) => LIVE_STATES.includes(a.state))
        .sort((x, y) => collator.compare(x.lotCode, y.lotCode) || collator.compare(x.guestName, y.guestName));
    });
  }

  /**
   * El vecino se olvidó de invitar y llama al puesto: la guardia de turno carga una invitación de un
   * día y un ingreso, a nombre de quien avisó. Vale lo mismo que una hecha desde el portal, y el
   * vecino la ve en el portal como cargada por la guardia.
   */
  @Post('phone-invitations')
  async phoneInvitation(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(phoneInvitationSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireOpenShift(tx, user.id);
      const lot = await requireActiveLot(tx, input.lotId);
      const caller = await tx.query<{ full_name: string }>(
        `select p.full_name from persons p
          where p.id = $1 and exists (
            select 1 from lot_links k
             where k.person_id = p.id and k.lot_id = $2 and k.kind = any ($3::text[]) and ${linkIsCurrent('k')})`,
        [input.calledByPersonId, lot.id, RESIDENT_KINDS],
      );
      if (!caller.rows[0]) {
        throw new BadRequestException('Esa persona no es residente vigente de la UF: no puede autorizar visitas.');
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into authorizations (community_id, lot_id, kind, category, guest_name, guest_document, plate, companions,
                                     notes, valid_from, valid_until, max_uses, created_by_user_id, created_by_person_id,
                                     created_by_name, channel)
         values ($1, $2, 'single', $3, $4, $5, $6, $7, $8, ${TODAY}, ${TODAY}, 1, $9, $10, $11, 'guard_phone')
         returning id`,
        [
          communityId,
          lot.id,
          input.category,
          input.guestName,
          input.guestDocument,
          input.plate,
          input.companions,
          input.notes,
          user.id,
          input.calledByPersonId,
          caller.rows[0].full_name,
        ],
      );
      const id = rows[0].id;
      // Con su credencial, el vecino puede compartirle el enlace al invitado como con cualquier otra.
      await tx.query('insert into credentials (community_id, authorization_id) values ($1, $2)', [communityId, id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'authorization.phone_create',
        entity: 'authorization',
        entityId: id,
        detail: {
          lotId: lot.id,
          calledByPersonId: input.calledByPersonId,
          guestName: input.guestName,
          category: input.category,
        },
      });
      const created = await tx.query<AuthorizationRow>(`${AUTHORIZATION_SELECT} where a.id = $1`, [id]);
      return toGuardView(created.rows[0], stateOf(created.rows[0], await communityRules(tx, communityId)));
    });
  }
}
