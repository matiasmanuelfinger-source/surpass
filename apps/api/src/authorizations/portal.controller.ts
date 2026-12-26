import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { blankAsNull, documentNumber, optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, isEffective, linkIsCurrent, orderByKind } from '../guard/guard-data';
import {
  AUTHORIZATION_SELECT,
  missingGuestFields,
  AuthorizationRow,
  CommunityRules,
  LIVE_STATES,
  ResidentLink,
  permanentGrant,
  communityRules,
  residentLink,
  stateOf,
} from './authorization-data';
import { CredentialCodes } from './credential-codes';
import { HOURLY_MARGIN_MINUTES, addDays, authorizationExpiry, daysInclusive, localToday } from './validity';

/** Con cualquiera de estas acciones una cuenta es de un residente y tiene portal. */
const RESIDENT: Action[] = ['invitations.create', 'movements.view_own_lot'];

/** Hasta cuántos días hacia adelante se puede dejar cargada una invitación. */
const MAX_DAYS_AHEAD = 90;
/** Cuántos días de movimientos de la UF ve el residente. */
const HISTORY_DAYS = 60;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'Esa fecha no existe');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');

const guest = {
  guestName: z.string().trim().min(1).max(120),
  guestDocument: blankAsNull(documentNumber),
  plate: blankAsNull(plate),
  companions: z.number().int().min(0).max(50).default(0),
  notes: optionalText(300),
};

/** Cada tipo de autorización admite solo las categorías que tienen sentido para su duración. */
const CATEGORIES = {
  single: ['visit', 'delivery', 'service'],
  range: ['visit', 'provider'],
  permanent: ['visit', 'employee', 'provider'],
} as const;

const createSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('single'),
    ...guest,
    category: z.enum(CATEGORIES.single).default('visit'),
    date: isoDate,
    // Delivery y servicio por horas: la franja en que llega y cuánto puede quedarse.
    timeFrom: time.nullish(),
    timeUntil: time.nullish(),
    stayMinutes: z
      .number()
      .int()
      .min(5, 'La permanencia es de al menos 5 minutos.')
      .max(720, 'La permanencia puede ser de hasta 12 horas.')
      .nullish(),
  }),
  z.object({
    kind: z.literal('range'),
    ...guest,
    category: z.enum(CATEGORIES.range).default('visit'),
    validFrom: isoDate,
    validUntil: isoDate,
  }),
  z.object({
    kind: z.literal('permanent'),
    ...guest,
    category: z.enum(CATEGORIES.permanent).default('visit'),
    weekdays: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'Elegí al menos un día')
      .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
    timeFrom: time,
    timeUntil: time,
    validUntil: blankAsNull(isoDate),
  }),
]).superRefine((input, ctx) => {
  if (input.kind !== 'single') return;
  const hourly = input.category === 'delivery' || input.category === 'service';
  const hasFrom = Boolean(input.timeFrom);
  const hasUntil = Boolean(input.timeUntil);
  if ((hasFrom || hasUntil) && !hourly) {
    ctx.addIssue({ code: 'custom', path: ['timeFrom'], message: 'La franja horaria es para delivery y servicio.' });
  } else if (hasFrom !== hasUntil) {
    ctx.addIssue({ code: 'custom', path: ['timeUntil'], message: 'Poné desde y hasta qué hora llega, o ninguna de las dos.' });
  } else if (hasFrom && input.timeFrom === input.timeUntil) {
    ctx.addIssue({ code: 'custom', path: ['timeUntil'], message: 'Desde y hasta no pueden ser la misma hora.' });
  }
  if (input.stayMinutes != null && !hourly) {
    ctx.addIssue({ code: 'custom', path: ['stayMinutes'], message: 'La permanencia propia es para delivery y servicio.' });
  }
});
type CreateInput = z.output<typeof createSchema>;

const NOT_RESIDENT = 'No sos residente vigente de esa UF.';

/** Portal del propietario: lo que un residente hace sobre su propia UF. */
@Controller('communities/:communityId')
export class PortalController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly codes: CredentialCodes,
  ) {}

  /**
   * Quién es el residente en el padrón, sobre qué UF puede actuar y con qué reglas del barrio
   * se arma una invitación, para que el portal no tenga que saberlas por su cuenta.
   */
  @Get('portal')
  async portal(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, RESIDENT, communityId);
    const mayPermanent = await this.access.has(user, 'authorizations.create_permanent', communityId);
    const mayHousehold = await this.access.has(user, 'household.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const rules = {
        today: localToday(),
        maxDaysAhead: MAX_DAYS_AHEAD,
        maxRangeDays: (await communityRules(tx, communityId)).maxRangeDays,
        categories: CATEGORIES,
      };
      const person = await tx.query<{ id: string; fullName: string }>(
        'select id, full_name as "fullName" from persons where user_id = $1',
        [user.id],
      );
      if (!person.rows[0]) return { person: null, lots: [], rules };
      const lots = await tx.query<{ lotId: string; code: string; block: string | null; kind: string; grant: boolean }>(
        `select * from (
           select distinct on (l.id) l.id as "lotId", l.code, l.block, k.kind, ${permanentGrant('k')} as "grant"
             from lot_links k join lots l on l.id = k.lot_id
            where k.person_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')}
            order by l.id, ${orderByKind('k')}) mine
         order by code`,
        [person.rows[0].id, RESIDENT_KINDS],
      );
      return {
        person: person.rows[0],
        lots: lots.rows.map(({ grant, ...lot }) => ({
          ...lot,
          canAuthorizePermanent: mayPermanent && grant,
          // El grupo familiar lo arma quien es titular hoy: el propietario, o el inquilino si la UF está alquilada.
          canManageHousehold: mayHousehold && (lot.kind === 'owner' || lot.kind === 'tenant'),
        })),
        rules,
      };
    });
  }

  @Get('lots/:lotId/authorizations')
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await this.requireResident(tx, user, lotId);
      const rules = await communityRules(tx, communityId);
      const { rows } = await tx.query<AuthorizationRow>(
        `${AUTHORIZATION_SELECT} where a.lot_id = $1 order by a.created_at desc, a.id limit 200`,
        [lotId],
      );
      return rows.map((row) => this.view(row, rules, communityId, user, me));
    });
  }

  @Post('lots/:lotId/authorizations')
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    const mayPermanent = await this.access.has(user, 'authorizations.create_permanent', communityId);
    const input = parseBody(createSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await this.requireResident(tx, user, lotId);
      if (input.kind === 'permanent' && !(mayPermanent && me.mayAuthorizePermanent)) {
        throw new ForbiddenException(
          'Solo el titular de la UF, o el familiar que habilite el propietario, crea autorizaciones permanentes.',
        );
      }
      const rules = await communityRules(tx, communityId);
      const dates = this.datesOf(input, rules);
      const { rows } = await tx.query<{ id: string }>(
        `insert into authorizations (community_id, lot_id, kind, category, guest_name, guest_document, plate, companions,
                                     notes, valid_from, valid_until, weekdays, time_from, time_until, max_uses,
                                     created_by_user_id, created_by_person_id, created_by_name, stay_minutes)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) returning id`,
        [
          communityId,
          lotId,
          input.kind,
          input.category,
          input.guestName,
          input.guestDocument,
          input.plate,
          input.companions,
          input.notes,
          dates.validFrom,
          dates.validUntil,
          input.kind === 'permanent' ? input.weekdays : null,
          input.kind === 'range' ? null : (input.timeFrom ?? null),
          input.kind === 'range' ? null : (input.timeUntil ?? null),
          input.kind === 'single' ? 1 : null,
          user.id,
          me.personId,
          me.fullName,
          input.kind === 'single' ? (input.stayMinutes ?? null) : null,
        ],
      );
      const id = rows[0].id;
      await tx.query('insert into credentials (community_id, authorization_id) values ($1, $2)', [communityId, id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'authorization.create',
        entity: 'authorization',
        entityId: id,
        detail: {
          lotId,
          kind: input.kind,
          ...(input.kind === 'single' && input.timeFrom
            ? { timeFrom: input.timeFrom, timeUntil: input.timeUntil }
            : {}),
          ...(input.kind === 'single' && input.stayMinutes != null ? { stayMinutes: input.stayMinutes } : {}),
        },
      });
      return this.view(await this.byId(tx, id), rules, communityId, user, me);
    });
  }

  /** Anular corta la autorización al instante: el QR y el enlace dejan de valer. */
  @Post('authorizations/:authorizationId/revoke')
  @HttpCode(200)
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('authorizationId', ParseUUIDPipe) authorizationId: string,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<{ lot_id: string; created_by_user_id: string; revoked_at: Date | null }>(
        'select lot_id, created_by_user_id, revoked_at from authorizations where id = $1 for update',
        [authorizationId],
      );
      const current = found.rows[0];
      if (!current) throw new NotFoundException('La autorización no existe en este barrio');
      const me = await this.requireResident(tx, user, current.lot_id);
      if (current.created_by_user_id !== user.id && me.kind !== 'owner') {
        throw new ForbiddenException('Solo puede anularla quien la creó o el titular de la UF.');
      }
      if (current.revoked_at) throw new ConflictException('Esa autorización ya estaba anulada.');
      await tx.query('update authorizations set revoked_at = now(), revoked_by_user_id = $2 where id = $1', [
        authorizationId,
        user.id,
      ]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'authorization.revoke',
        entity: 'authorization',
        entityId: authorizationId,
      });
      return this.view(await this.byId(tx, authorizationId), await communityRules(tx, communityId), communityId, user, me);
    });
  }

  /** Ingresos y egresos de la UF. No lleva documentos: al residente le alcanza con saber quién y cuándo. */
  @Get('lots/:lotId/movements')
  async movements(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assert(user, 'movements.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await this.requireResident(tx, user, lotId);
      const { rows } = await tx.query(
        `select m.id, m.direction, m.occurred_at as "occurredAt", m.category, m.full_name as "fullName", m.plate,
                m.companions, g.name as "gateName", m.basis,
                case m.basis when 'consultation' then q.answered_by_name
                             when 'authorization' then a.created_by_name end as "authorizedBy",
                case when m.basis = 'consultation' then q.channel end as "approvalChannel"
           from movements m
           join guard_posts gp on gp.id = m.guard_post_id
           join gates g on g.id = gp.gate_id
           left join consultations q on q.id = m.consultation_id
           left join authorizations a on a.id = m.authorization_id
          where m.lot_id = $1 and ${isEffective('m')} and m.occurred_at > now() - make_interval(days => $2)
          order by m.occurred_at desc, m.created_at desc limit 200`,
        [lotId, HISTORY_DAYS],
      );
      return rows;
    });
  }

  // ---- Ayudas ----

  private async requireResident(tx: Tx, user: AuthUser, lotId: string): Promise<ResidentLink> {
    const link = await residentLink(tx, user.id, lotId);
    if (!link) throw new ForbiddenException(NOT_RESIDENT);
    return link;
  }

  private async byId(tx: Tx, id: string): Promise<AuthorizationRow> {
    const { rows } = await tx.query<AuthorizationRow>(`${AUTHORIZATION_SELECT} where a.id = $1`, [id]);
    return rows[0];
  }

  /** Fechas de vigencia según el tipo, validadas contra hoy y contra las reglas del barrio. */
  private datesOf(input: CreateInput, rules: CommunityRules): { validFrom: string; validUntil: string | null } {
    const today = localToday();
    const latestStart = addDays(today, MAX_DAYS_AHEAD);
    const invalid = (field: string, message: string) =>
      new BadRequestException({ message: 'Datos inválidos', errors: [{ field, message }] });

    if (input.kind === 'single') {
      if (input.date < today) throw invalid('date', 'La fecha ya pasó');
      if (input.date > latestStart) throw invalid('date', `Se puede invitar hasta ${MAX_DAYS_AHEAD} días hacia adelante`);
      if (input.timeFrom && input.timeUntil) {
        // Una franja de hoy que ya terminó (sin contar la media hora de margen) no se anuncia.
        const end = authorizationExpiry(
          { kind: 'single', validFrom: input.date, validUntil: input.date, weekdays: null, timeFrom: input.timeFrom,
            timeUntil: input.timeUntil, maxUses: 1, revoked: false },
          0,
        );
        if (end && end.getTime() - HOURLY_MARGIN_MINUTES * 60_000 <= Date.now()) throw invalid('timeUntil', 'Esa franja ya pasó.');
      }
      return { validFrom: input.date, validUntil: input.date };
    }
    if (input.kind === 'range') {
      if (input.validFrom < today) throw invalid('validFrom', 'La fecha de inicio ya pasó');
      if (input.validFrom > latestStart) {
        throw invalid('validFrom', `Se puede invitar hasta ${MAX_DAYS_AHEAD} días hacia adelante`);
      }
      if (input.validUntil < input.validFrom) throw invalid('validUntil', 'La fecha de fin no puede ser anterior a la de inicio');
      if (daysInclusive(input.validFrom, input.validUntil) > rules.maxRangeDays) {
        throw invalid('validUntil', `Una invitación por rango dura como máximo ${rules.maxRangeDays} días`);
      }
      return { validFrom: input.validFrom, validUntil: input.validUntil };
    }
    if (input.validUntil !== null && input.validUntil < today) throw invalid('validUntil', 'La fecha de fin ya pasó');
    return { validFrom: today, validUntil: input.validUntil };
  }

  /** La autorización como la ve el residente, con su estado y el enlace para compartir. */
  private view(row: AuthorizationRow, rules: CommunityRules, communityId: string, user: AuthUser, me: ResidentLink) {
    const state = stateOf(row, rules);
    return {
      id: row.id,
      lotId: row.lotId,
      lotCode: row.lotCode,
      kind: row.kind,
      category: row.category,
      guestName: row.guestName,
      guestDocument: row.guestDocument,
      plate: row.plate,
      // El invitado ya completó todo lo que la guardia le pediría y tiene su código.
      guestReady: missingGuestFields(row).length === 0,
      companions: row.companions,
      notes: row.notes,
      validFrom: row.validFrom,
      validUntil: row.validUntil,
      weekdays: row.weekdays,
      timeFrom: row.timeFrom,
      timeUntil: row.timeUntil,
      stayMinutes: row.stayMinutes,
      createdByName: row.createdByName,
      channel: row.channel,
      createdAt: row.createdAt,
      revokedAt: row.revokedAt,
      revokeReason: row.revokeReason,
      state,
      uses: row.uses,
      lastEntryAt: row.lastEntryAt,
      insideSince: row.inside?.since ?? null,
      link: this.codes.linkToken({ credentialId: row.credentialId, communityId }),
      canRevoke: LIVE_STATES.includes(state) && (row.createdByUserId === user.id || me.kind === 'owner'),
    };
  }
}
