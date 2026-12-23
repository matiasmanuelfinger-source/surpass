import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { ResidentLink, residentLink } from '../authorizations/authorization-data';
import { addDays, localToday } from '../authorizations/validity';
import { AccessService } from '../authz/access.service';
import { blankAsNull, documentNumber, optionalText } from '../common/fields';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE } from '../guard/guard-data';
import { isoDate } from '../registry/registry.controller';
import { EVENT_SELECT, EventState } from './event-data';

/** Hasta cuántos días hacia adelante se puede dejar armado un evento, como una invitación. */
const MAX_DAYS_AHEAD = 90;
/** Invitados que admite un evento. Para más gente, la administración tiene que intervenir. */
const MAX_GUESTS = 300;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');
const guestSchema = z.object({
  fullName: z.string().trim().min(1, 'Falta el nombre de un invitado').max(120),
  documentNumber: blankAsNull(documentNumber),
});
const guestList = z
  .array(guestSchema)
  .max(MAX_GUESTS, `Un evento admite hasta ${MAX_GUESTS} invitados`)
  .superRefine((guests, ctx) => {
    const seen = new Set<string>();
    for (const g of guests) {
      if (!g.documentNumber) continue;
      if (seen.has(g.documentNumber)) {
        ctx.addIssue({ code: 'custom', message: `El documento ${g.documentNumber} está dos veces en la lista.` });
        return;
      }
      seen.add(g.documentNumber);
    }
  });

const createSchema = z
  .object({
    title: z.string().trim().min(1, 'Contá qué se festeja').max(120),
    date: isoDate,
    timeFrom: time,
    timeUntil: time,
    notes: optionalText(300),
    guests: guestList.default([]),
    // Reserva de un espacio común de la UF donde se hace el evento; sin ella, es en la UF.
    bookingId: z.string().uuid().nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.timeFrom !== v.timeUntil, {
    path: ['timeUntil'],
    message: 'La hora de fin tiene que ser distinta de la de comienzo',
  })
  .refine((v) => v.date >= localToday(), { path: ['date'], message: 'Esa fecha ya pasó' })
  .refine((v) => v.date <= addDays(localToday(), MAX_DAYS_AHEAD), {
    path: ['date'],
    message: `Un evento se arma con hasta ${MAX_DAYS_AHEAD} días de anticipación`,
  });
const addSchema = z.object({ guests: guestList.refine((g) => g.length > 0, 'Sumá al menos un invitado') });

const NOT_RESIDENT = 'No sos residente vigente de esa UF.';

interface EventView {
  id: string;
  lotId: string;
  createdByUserId: string;
  state: EventState;
  guests: { id: string; fullName: string; documentNumber: string | null }[];
}

/**
 * Eventos del lado del residente: arma el festejo de su UF con la lista de invitados, la completa,
 * quita a alguien o lo cancela. Lo modifica quien lo armó o el titular de la UF.
 */
@Controller('communities/:communityId')
export class EventsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('lots/:lotId/events')
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await requireResident(tx, user, lotId);
      // Los que vienen y los de los últimos 30 días; los cancelados, al final de cada grupo.
      const { rows } = await tx.query<EventView>(
        `${EVENT_SELECT}
          where e.lot_id = $1 and e.ends_at > now() - interval '30 days'
          order by (e.ends_at > now()) desc, e.starts_at, e.id limit 100`,
        [lotId],
      );
      return rows.map((row) => withManage(row, user, me));
    });
  }

  @Post('lots/:lotId/events')
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    const input = parseBody(createSchema, body);
    // Dos pedidos a la vez sobre la misma reserva: el segundo choca con `events_booking_key`.
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await requireResident(tx, user, lotId);
      // Si la hora de fin es menor que la de comienzo, el evento termina al día siguiente.
      const { rows: times } = await tx.query<{ startsAt: Date; endsAt: Date; past: boolean }>(
        `select starts_at as "startsAt", ends_at as "endsAt", ends_at <= now() as past
           from (select ($1::date + $2::time) at time zone '${TIME_ZONE}' as starts_at,
                        ($1::date + case when $3::time <= $2::time then 1 else 0 end + $3::time)
                          at time zone '${TIME_ZONE}' as ends_at) t`,
        [input.date, input.timeFrom, input.timeUntil],
      );
      if (times[0].past) throw new BadRequestException('Ese horario ya pasó.');
      if (input.bookingId) await requireBookingFor(tx, input.bookingId, lotId, times[0].startsAt, times[0].endsAt);
      const { rows } = await tx.query<{ id: string }>(
        `insert into events (community_id, lot_id, title, starts_at, ends_at, notes, created_by_user_id,
                             created_by_person_id, created_by_name, booking_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [
          communityId,
          lotId,
          input.title,
          times[0].startsAt,
          times[0].endsAt,
          input.notes,
          user.id,
          me.personId,
          me.fullName,
          input.bookingId,
        ],
      );
      const id = rows[0].id;
      await insertGuests(tx, communityId, id, user.id, input.guests);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'event.create',
        entity: 'event',
        entityId: id,
        detail: { lotId, guests: input.guests.length, ...(input.bookingId ? { bookingId: input.bookingId } : {}) },
      });
      return withManage(await eventById(tx, id), user, me);
    }).catch((err: unknown) => {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Esa reserva ya tiene un evento.');
      throw err;
    });
  }

  @Post('events/:eventId/guests')
  async addGuests(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    const { guests } = parseBody(addSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await lockEditableEvent(tx, user, eventId);
      const { rows: listed } = await tx.query<{ count: number }>(
        'select count(*)::int as count from event_guests where event_id = $1 and removed_at is null',
        [eventId],
      );
      if (listed[0].count + guests.length > MAX_GUESTS) {
        throw new ConflictException(`Un evento admite hasta ${MAX_GUESTS} invitados.`);
      }
      const documents = guests.map((g) => g.documentNumber).filter((d) => d !== null);
      const { rows: repeated } = await tx.query<{ fullName: string; documentNumber: string }>(
        `select full_name as "fullName", document_number as "documentNumber" from event_guests
          where event_id = $1 and removed_at is null and document_number = any($2::text[])
          order by seq limit 1`,
        [eventId, documents],
      );
      if (repeated[0]) {
        throw new ConflictException(
          `${repeated[0].fullName} ya está en la lista con el documento ${repeated[0].documentNumber}.`,
        );
      }
      await insertGuests(tx, communityId, eventId, user.id, guests);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'event.guests_add',
        entity: 'event',
        entityId: eventId,
        detail: { eventId, guests: guests.length },
      });
      return withManage(await eventById(tx, eventId), user, me);
    });
  }

  @Post('events/:eventId/guests/:guestId/remove')
  async removeGuest(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('guestId', ParseUUIDPipe) guestId: string,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await lockEditableEvent(tx, user, eventId);
      const { rowCount } = await tx.query(
        `update event_guests set removed_at = now(), removed_by = $3
          where id = $1 and event_id = $2 and removed_at is null`,
        [guestId, eventId, user.id],
      );
      if (!rowCount) throw new NotFoundException('Esa persona no está en la lista del evento.');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'event.guest_remove',
        entity: 'event_guest',
        entityId: guestId,
        detail: { eventId, guestId },
      });
      return withManage(await eventById(tx, eventId), user, me);
    });
  }

  @Post('events/:eventId/cancel')
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ) {
    await this.access.assert(user, 'invitations.create', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const me = await lockEditableEvent(tx, user, eventId);
      await tx.query('update events set cancelled_at = now(), cancelled_by = $2 where id = $1', [eventId, user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'event.cancel',
        entity: 'event',
        entityId: eventId,
        detail: { eventId },
      });
      return withManage(await eventById(tx, eventId), user, me);
    });
  }
}

/**
 * La reserva sobre la que se arma un evento: de la misma UF, en pie, sin otro evento y abarcando
 * su horario. Queda bloqueada hasta el final de la transacción, así nadie la cancela en el medio.
 */
async function requireBookingFor(tx: Tx, bookingId: string, lotId: string, startsAt: Date, endsAt: Date) {
  const { rows } = await tx.query<{
    lotId: string;
    cancelled: boolean;
    covers: boolean;
    amenity: string;
    from: string;
    until: string;
    taken: boolean;
    pending: boolean;
  }>(
    `select b.lot_id as "lotId", b.cancelled_at is not null as cancelled,
            b.starts_at <= $2 and b.ends_at >= $3 as covers, a.name as amenity,
            to_char(b.starts_at at time zone '${TIME_ZONE}', 'HH24:MI') as "from",
            to_char(b.ends_at at time zone '${TIME_ZONE}', 'HH24:MI') as until,
            exists (select 1 from events e where e.booking_id = b.id and e.cancelled_at is null) as taken,
            b.needs_approval and not exists (select 1 from amenity_booking_reviews r where r.booking_id = b.id) as pending
       from amenity_bookings b join amenities a on a.id = b.amenity_id
      where b.id = $1 for update of b`,
    [bookingId, startsAt, endsAt],
  );
  const booking = rows[0];
  if (!booking) throw new NotFoundException('Esa reserva no existe en este barrio.');
  if (booking.lotId !== lotId) throw new ConflictException('Esa reserva no es de esta UF.');
  if (booking.cancelled) throw new ConflictException('Esa reserva está cancelada.');
  if (booking.pending) throw new ConflictException('Esa reserva todavía espera la aprobación de la administración.');
  if (booking.taken) throw new ConflictException('Esa reserva ya tiene un evento.');
  if (!booking.covers) {
    throw new ConflictException(
      `El evento tiene que quedar dentro de la reserva del ${booking.amenity}, de ${booking.from} a ${booking.until}.`,
    );
  }
}

async function requireResident(tx: Tx, user: AuthUser, lotId: string): Promise<ResidentLink> {
  const me = await residentLink(tx, user.id, lotId);
  if (!me) throw new ForbiddenException(NOT_RESIDENT);
  return me;
}

/** Lo modifica quien lo armó o el titular de hoy: el propietario, o el inquilino si la UF está alquilada. */
const mayManage = (event: { createdByUserId: string }, user: AuthUser, me: ResidentLink) =>
  event.createdByUserId === user.id || me.kind === 'owner' || me.kind === 'tenant';

const withManage = (event: EventView, user: AuthUser, me: ResidentLink) => ({
  ...event,
  canManage: mayManage(event, user, me) && (event.state === 'upcoming' || event.state === 'open'),
});

/** El evento, bloqueado para modificarlo, si quien pide puede y el evento todavía admite cambios. */
async function lockEditableEvent(tx: Tx, user: AuthUser, eventId: string): Promise<ResidentLink> {
  const { rows } = await tx.query<{ lotId: string; createdByUserId: string; cancelled: boolean; ended: boolean }>(
    `select lot_id as "lotId", created_by_user_id as "createdByUserId", cancelled_at is not null as cancelled,
            ends_at <= now() as ended
       from events where id = $1 for update`,
    [eventId],
  );
  const event = rows[0];
  if (!event) throw new NotFoundException('El evento no existe.');
  const me = await requireResident(tx, user, event.lotId);
  if (!mayManage(event, user, me)) throw new ForbiddenException('Solo lo modifica quien lo armó o el titular de la UF.');
  if (event.cancelled) throw new ConflictException('El evento está cancelado: ya no se modifica.');
  if (event.ended) throw new ConflictException('El evento ya terminó: ya no se modifica.');
  return me;
}

async function insertGuests(
  tx: Tx,
  communityId: string,
  eventId: string,
  userId: string,
  guests: { fullName: string; documentNumber: string | null }[],
): Promise<void> {
  if (guests.length === 0) return;
  // Uno por uno, en el orden de la lista: así `seq` respeta el orden en que se cargaron.
  for (const g of guests) {
    await tx.query(
      `insert into event_guests (community_id, event_id, full_name, document_number, created_by)
       values ($1, $2, $3, $4, $5)`,
      [communityId, eventId, g.fullName, g.documentNumber, userId],
    );
  }
}

async function eventById(tx: Tx, id: string): Promise<EventView> {
  const { rows } = await tx.query<EventView>(`${EVENT_SELECT} where e.id = $1`, [id]);
  return rows[0];
}
