import { insuranceRefusal } from '../insurance/insurance-rule';
import { CredentialCodes } from '../authorizations/credential-codes';
import { bookingConfirmed } from '../amenities/booking-rules';
import { GUARD_BOOKING_SELECT } from '../amenities/guard-bookings.controller';
import { Body, Controller, Get, Header, HttpException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import {
  AUTHORIZATION_SELECT,
  AuthorizationRow,
  communityRules,
  stateOf,
  toGuardView,
} from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { blankAsNull, optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { GUARD_EVENT_WINDOW, GUARD_GUEST_SELECT, usableEventGuest } from '../events/event-data';
import { curfewAt, stayLimit } from '../platform/access-rules';
import { GUARD_WORKER_SELECT, usableWorker } from '../works/work-data';
import { GUARD_BLOCK_COLUMNS, activeBlockFor, blockIsActive } from './block-list';
import {
  INSIDE_SELECT,
  RESIDENT_KINDS,
  Shift,
  TODAY,
  VISITOR_CATEGORIES,
  linkIsCurrent,
  orderByKind,
  requireLot,
  requireOpenShift,
} from './guard-data';
import {
  currentLinkKind,
  hasEffectiveExit,
  insertExit,
  latestOfChain,
  openStayOf,
  recordConsultation,
  usableAuthorization,
} from './movement-rules';
import { companionsField, identify, identityKey, lock, visitorSchema } from './visit-data';

/** Registros por envío: el puesto sube de a tandas lo que juntó sin conexión. */
const MAX_RECORDS = 200;
/** Lo registrado hace más que esto no se sube solo: lo carga a mano el supervisor. */
const MAX_AGE_HOURS = 72;
/** Tolerancia para un reloj de la computadora del puesto un poco adelantado. */
const CLOCK_SKEW_MS = 2 * 60_000;

const clientId = z.string().uuid();
const occurredAt = z.iso.datetime({ offset: true });

const entrySchema = z
  .object({
    kind: z.literal('entry'),
    clientId,
    occurredAt,
    personId: z.string().uuid().optional(),
    visitor: visitorSchema.optional(),
    lotId: z.string().uuid(),
    plate: blankAsNull(plate),
    companions: companionsField.default(0),
    notes: optionalText(300),
    method: z.enum(['manual', 'dni_scan', 'qr']).default('manual'),
    category: z.enum(VISITOR_CATEGORIES).default('visit'),
    // Por qué el guardia lo dejó entrar sin conexión. La API lo verifica al recibirlo.
    basis: z.enum(['registry', 'authorization', 'work', 'event', 'phone']),
    authorizationId: z.string().uuid().optional(),
    workerId: z.string().uuid().optional(),
    eventGuestId: z.string().uuid().optional(),
    answeredByPersonId: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) => (v.personId === undefined) !== (v.visitor === undefined), {
    path: ['visitor'],
    message: 'Indicá una persona del padrón o los datos de la visita',
  })
  .refine(
    (v) =>
      ({
        registry: v.personId !== undefined,
        authorization: v.authorizationId !== undefined,
        work: v.workerId !== undefined,
        event: v.eventGuestId !== undefined,
        phone: v.answeredByPersonId !== undefined,
      })[v.basis],
    { path: ['basis'], message: 'Falta el dato que respalda el ingreso' },
  );

const exitSchema = z
  .object({
    kind: z.literal('exit'),
    clientId,
    occurredAt,
    entryId: z.string().uuid().optional(),
    // Ingreso registrado sin conexión que todavía no tiene número en la API.
    entryClientId: z.string().uuid().optional(),
    personId: z.string().uuid().optional(),
    lotId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (v) =>
      [
        v.entryId !== undefined,
        v.entryClientId !== undefined,
        v.personId !== undefined && v.lotId !== undefined,
      ].filter(Boolean).length === 1,
    { message: 'Indicá el ingreso que cierra la salida, o el residente y su UF' },
  );

const syncSchema = z.object({
  records: z
    .array(z.union([entrySchema, exitSchema]))
    .min(1)
    .max(MAX_RECORDS),
});
type EntryRecord = z.output<typeof entrySchema>;
type ExitRecord = z.output<typeof exitSchema>;

type Status = 'recorded' | 'flagged' | 'already' | 'skipped' | 'rejected';
interface SyncResult {
  clientId: string;
  status: Status;
  movementId: string | null;
  message: string | null;
}

/** Un registro que no se puede subir: el puesto lo muestra con el motivo y lo deja de lado. */
class Rejected extends Error {}
/** Una salida que ya no hace falta: alguien la registró por otro lado. */
class Skipped extends Error {}

const messageOf = (err: HttpException): string => {
  const response = err.getResponse();
  if (typeof response === 'string') return response;
  const message = (response as { message?: unknown }).message;
  return typeof message === 'string' ? message : err.message;
};

/**
 * Puesto sin internet. Con el turno abierto, el puesto baja un paquete con lo que necesita para
 * decidir sin conexión; al volver, sube lo que registró, con la hora en que pasó. La API verifica
 * cada ingreso al recibirlo y lo que no puede verificar lo registra igual, marcado para el
 * supervisor: lo que pasó en la puerta no se pierde.
 */
@Controller('communities/:communityId')
export class OfflineController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly codes: CredentialCodes,
  ) {}

  @Get('guard/offline-package')
  @Header('Cache-Control', 'private, no-store')
  async offlinePackage(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireOpenShift(tx, user.id);
      const lots = await tx.query('select id as "lotId", code from lots where retired_at is null order by code');
      // Solo quien hoy tiene un vínculo vigente: a los demás se los consulta como a cualquier visita.
      const persons = await tx.query(
        `select p.id as "personId", p.full_name as "fullName", p.document_number as "documentNumber", p.phone,
                json_agg(json_build_object('lotId', l.id, 'lotCode', l.code, 'kind', k.kind,
                                           'resident', k.kind = any($1::text[]))
                         order by l.code, ${orderByKind('k')}) as links
           from persons p
           join lot_links k on k.person_id = p.id and ${linkIsCurrent('k')}
           join lots l on l.id = k.lot_id
          group by p.id
          order by lower(p.full_name), p.id`,
        [RESIDENT_KINDS],
      );
      const vehicles = await tx.query(
        `select v.plate, v.person_id as "personId", v.lot_id as "lotId" from vehicles v
          where exists (select 1 from lot_links k where k.person_id = v.person_id and ${linkIsCurrent('k')})
          order by v.plate`,
      );
      const candidates = await tx.query<AuthorizationRow>(
        `${AUTHORIZATION_SELECT}
          where a.revoked_at is null
            and a.valid_from <= ${TODAY} + 1 and (a.valid_until is null or a.valid_until >= ${TODAY} - 1)`,
      );
      const rules = await communityRules(tx, communityId);
      const live = candidates.rows
        .map((row) => toGuardView(row, stateOf(row, rules)))
        .filter((a) => a.state === 'valid' || a.state === 'upcoming' || a.state === 'out_of_schedule');
      // Sin conexión, el QR se reconoce por su credencial y el puesto verifica la firma con la clave
      // pública que va en el paquete. Lo registrado con un QR se verifica igual al subirlo.
      const credentials = await tx.query<{ id: string; authorizationId: string }>(
        'select id, authorization_id as "authorizationId" from credentials where authorization_id = any($1::uuid[]) order by created_at',
        [live.map((a) => a.authorizationId)],
      );
      const authorizations = live.map((a) => ({
        ...a,
        credentialIds: credentials.rows.filter((c) => c.authorizationId === a.authorizationId).map((c) => c.id),
      }));
      const workers = await tx.query(
        `${GUARD_WORKER_SELECT} where k.removed_at is null and w.closed_at is null and w.valid_until >= ${TODAY}`,
      );
      const eventGuests = await tx.query(
        `${GUARD_GUEST_SELECT} where g.removed_at is null and ${GUARD_EVENT_WINDOW('e')}`,
      );
      const blocks = await tx.query(
        `select ${GUARD_BLOCK_COLUMNS}, b.person_id as "personId" from block_list_entries b where ${blockIsActive('b')}`,
      );
      const inside = await tx.query(`${INSIDE_SELECT} order by m.occurred_at`);
      // Las reservas que siguen en pie de acá a 24 horas: el puesto puede quedar sin conexión un rato largo.
      const bookings = await tx.query(
        `${GUARD_BOOKING_SELECT}
          where ${bookingConfirmed('b')} and b.ends_at > now() and b.starts_at < now() + interval '24 hours'
          order by b.starts_at, a.name, b.id`,
      );
      const body = {
        generatedAt: new Date().toISOString(),
        communityId,
        qrPublicKey: this.codes.qrPublicKey(),
        lots: lots.rows,
        persons: persons.rows,
        vehicles: vehicles.rows,
        authorizations,
        workers: workers.rows,
        eventGuests: eventGuests.rows,
        blocks: blocks.rows,
        inside: inside.rows,
        bookings: bookings.rows,
      };
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'guard.offline_package',
        entity: 'community',
        entityId: communityId,
        detail: {
          persons: body.persons.length,
          authorizations: body.authorizations.length,
          workers: body.workers.length,
          eventGuests: body.eventGuests.length,
          blocks: body.blocks.length,
          inside: body.inside.length,
          bookings: body.bookings.length,
        },
      });
      return body;
    });
  }

  @Post('movements/offline')
  async sync(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { records } = parseBody(syncSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireOpenShift(tx, user.id);
      const results: SyncResult[] = [];
      // En orden: una salida puede cerrar un ingreso que viene antes en el mismo envío. Cada registro
      // va en su propio punto de guardado, así uno que no se puede subir no arrastra a los demás.
      for (const record of records) {
        await tx.query('savepoint offline_record');
        try {
          results.push(
            record.kind === 'entry'
              ? await this.entry(tx, user, communityId, record)
              : await this.exit(tx, user, communityId, record),
          );
          await tx.query('release savepoint offline_record');
        } catch (err) {
          await tx.query('rollback to savepoint offline_record');
          const status: Status | null =
            err instanceof Skipped
              ? 'skipped'
              : err instanceof Rejected || (err instanceof HttpException && err.getStatus() < 500)
                ? 'rejected'
                : null;
          if (!status) throw err;
          const message = err instanceof HttpException ? messageOf(err) : (err as Error).message;
          results.push({ clientId: record.clientId, status, movementId: null, message });
        }
      }
      return { results };
    });
  }

  /** Lo ya subido no se vuelve a registrar: el puesto puede reintentar sin miedo. */
  private async already(tx: Tx, clientId: string): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>('select id from movements where offline_client_id = $1', [
      clientId,
    ]);
    return rows[0]?.id ?? null;
  }

  /** El turno de quien registró que estaba abierto a esa hora, y que la hora tenga sentido. */
  private async shiftAt(tx: Tx, userId: string, at: string): Promise<Pick<Shift, 'id' | 'guardPostId'>> {
    const when = new Date(at).getTime();
    if (when > Date.now() + CLOCK_SKEW_MS) {
      throw new Rejected('La hora es posterior a este momento: revisá el reloj de la computadora del puesto.');
    }
    if (when < Date.now() - MAX_AGE_HOURS * 3_600_000) {
      throw new Rejected(`Pasaron más de ${MAX_AGE_HOURS} horas: registralo a mano con el supervisor.`);
    }
    const { rows } = await tx.query<{ id: string; guardPostId: string }>(
      `select id, guard_post_id as "guardPostId" from shifts
        where user_id = $1 and started_at <= $2 and (ended_at is null or ended_at >= $2)
        order by started_at desc limit 1`,
      [userId, at],
    );
    if (!rows[0]) throw new Rejected('No tenías un turno abierto a esa hora.');
    return rows[0];
  }

  private async entry(tx: Tx, user: AuthUser, communityId: string, r: EntryRecord): Promise<SyncResult> {
    const done = await this.already(tx, r.clientId);
    if (done) return { clientId: r.clientId, status: 'already', movementId: done, message: null };
    const shift = await this.shiftAt(tx, user.id, r.occurredAt);
    const lot = await requireLot(tx, r.lotId);
    const who = await identify(tx, r);
    await lock(tx, identityKey(communityId, who));

    const flags: string[] = [];
    const messages: string[] = [];
    let notes = r.notes;
    const block = await activeBlockFor(tx, who, r.plate);
    if (block) {
      flags.push('offline_blocked');
      messages.push(`Tenía prohibido el ingreso: ${block.reason}.`);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'block.hit',
        entity: 'block',
        entityId: block.id,
        detail: { blockId: block.id, lotId: lot.id, fullName: who.fullName, offline: true },
      });
    }

    let basis: string = r.basis === 'phone' ? 'consultation' : r.basis;
    let category: string = r.category;
    let consultationId: string | null = null;
    const ids = {
      authorizationId: null as string | null,
      workerId: null as string | null,
      eventGuestId: null as string | null,
    };
    try {
      if (r.basis === 'registry') {
        const kind = r.personId ? await currentLinkKind(tx, r.personId, lot.id) : null;
        if (!kind) throw new Rejected(`No figura como residente vigente de la UF ${lot.code}.`);
        category = RESIDENT_KINDS.includes(kind) ? 'resident' : kind;
        const uninsured = await insuranceRefusal(tx, communityId, r.personId!, kind);
        if (uninsured) throw new Rejected(uninsured);
      } else if (r.basis === 'authorization') {
        const authorization = await usableAuthorization(tx, communityId, r.authorizationId!, lot.id);
        ids.authorizationId = authorization.id;
        category = authorization.category;
        if (authorization.guestDocument && who.documentNumber && authorization.guestDocument !== who.documentNumber) {
          flags.push('document_mismatch');
        }
      } else if (r.basis === 'work') {
        ids.workerId = (await usableWorker(tx, r.workerId!, lot.id, who.documentNumber)).id;
        category = 'provider';
      } else if (r.basis === 'event') {
        ids.eventGuestId = (await usableEventGuest(tx, r.eventGuestId!, lot.id, who.documentNumber)).id;
        category = 'visit';
      } else {
        consultationId = await recordConsultation(tx, {
          communityId,
          lotId: lot.id,
          who,
          outcome: 'approved',
          answeredByPersonId: r.answeredByPersonId!,
          shiftId: shift.id,
          guardUserId: user.id,
        });
      }
    } catch (err) {
      if (!(err instanceof Rejected || (err instanceof HttpException && err.getStatus() < 500))) throw err;
      // Lo que no se puede verificar se registra igual: la persona ya entró.
      const reason = err instanceof HttpException ? messageOf(err) : err.message;
      basis = 'offline';
      category = r.category;
      consultationId = null;
      Object.assign(ids, { authorizationId: null, workerId: null, eventGuestId: null });
      flags.push('offline_unverified');
      messages.push(reason);
      notes = [r.notes, `Registrado sin conexión. No se pudo verificar: ${reason}`].filter(Boolean).join(' · ');
    }

    if (category !== 'resident') {
      // Si figuraba adentro desde antes, esa estadía se cierra como cuando se registra en línea.
      const open = await openStayOf(tx, who);
      if (open && open.occurred_at.getTime() < new Date(r.occurredAt).getTime()) {
        await insertExit(tx, communityId, open, shift, user.id, 'regularization', {
          occurredAt: r.occurredAt,
          clientId: null,
        });
      }
    }

    const maxStay = await stayLimit(tx, communityId, category);
    // El toque de queda se cuenta desde la hora en que entró, no desde que se subió.
    const curfew = await curfewAt(tx, communityId, category, who.personId, lot.id, {
      enteredAt: r.occurredAt,
      eventGuestId: ids.eventGuestId,
      authorizationId: ids.authorizationId,
    });
    const { rows } = await tx.query<{ id: string }>(
      `with fresh as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                              method, category, person_id, full_name, document_number, lot_id, plate, companions, notes,
                              basis, consultation_id, max_stay_minutes, authorization_id, review_flags, work_worker_id,
                              event_guest_id, offline_client_id, curfew_at)
       select id, id, $1, 'entry', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
              $21, $22, $23
         from fresh
       returning id`,
      [
        communityId,
        r.occurredAt,
        shift.id,
        shift.guardPostId,
        user.id,
        r.method,
        category,
        who.personId,
        who.fullName,
        who.documentNumber,
        lot.id,
        r.plate,
        r.companions,
        notes,
        basis,
        consultationId,
        maxStay,
        ids.authorizationId,
        flags,
        ids.workerId,
        ids.eventGuestId,
        r.clientId,
        curfew,
      ],
    );
    const id = rows[0].id;
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'movement.entry',
      entity: 'movement',
      entityId: id,
      detail: { lotId: lot.id, category, basis, offline: true, ...(flags.length ? { reviewFlags: flags } : {}) },
    });
    const flagged = flags.some((f) => f.startsWith('offline_'));
    return {
      clientId: r.clientId,
      status: flagged ? 'flagged' : 'recorded',
      movementId: id,
      message: flagged ? messages.join(' ') : null,
    };
  }

  private async exit(tx: Tx, user: AuthUser, communityId: string, r: ExitRecord): Promise<SyncResult> {
    const done = await this.already(tx, r.clientId);
    if (done) return { clientId: r.clientId, status: 'already', movementId: done, message: null };
    const shift = await this.shiftAt(tx, user.id, r.occurredAt);
    const offline = { occurredAt: r.occurredAt, clientId: r.clientId };
    let id: string;
    if (r.personId && r.lotId) {
      const lot = await requireLot(tx, r.lotId);
      const who = await identify(tx, { personId: r.personId });
      const kind = await currentLinkKind(tx, r.personId, lot.id);
      if (!kind || !RESIDENT_KINDS.includes(kind)) {
        throw new Rejected('Solo un residente vigente de la UF puede salir sin un ingreso registrado.');
      }
      const { rows } = await tx.query<{ id: string }>(
        `with fresh as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id,
                                guard_user_id, method, category, person_id, full_name, document_number, lot_id,
                                offline_client_id)
         select id, id, $1, 'exit', $2, $3, $4, $5, 'manual', 'resident', $6, $7, $8, $9, $10 from fresh
         returning id`,
        [
          communityId,
          r.occurredAt,
          shift.id,
          shift.guardPostId,
          user.id,
          who.personId,
          who.fullName,
          who.documentNumber,
          lot.id,
          r.clientId,
        ],
      );
      id = rows[0].id;
    } else {
      const entryId = r.entryId ?? (await this.already(tx, r.entryClientId!));
      if (!entryId) throw new Rejected('El ingreso de esta salida todavía no se subió.');
      const entry = await latestOfChain(tx, entryId);
      if (!entry || entry.direction !== 'entry') throw new Rejected('El ingreso no existe en este barrio');
      await lock(tx, `exit:${entry.origin_id}`);
      if (entry.voided) throw new Skipped('Ese ingreso está anulado.');
      if (await hasEffectiveExit(tx, entry.origin_id)) throw new Skipped('Ya tenía la salida registrada.');
      id = await insertExit(tx, communityId, entry, shift, user.id, 'manual', offline);
    }
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'movement.exit',
      entity: 'movement',
      entityId: id,
      detail: { offline: true },
    });
    return { clientId: r.clientId, status: 'recorded', movementId: id, message: null };
  }
}
