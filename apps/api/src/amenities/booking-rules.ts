import { ConflictException, NotFoundException } from '@nestjs/common';
import { writeAudit } from '../audit/audit';
import { ResidentLink, residentLink } from '../authorizations/authorization-data';
import { pgErrorCode } from '../common/http';
import { chargeBooking } from '../fees/ledger';
import { Tx } from '../db/database';
import { RESIDENT_KINDS, TIME_ZONE, linkIsCurrent } from '../guard/guard-data';

export const AMENITY_SELECT = `
  select a.id, a.name, a.description, to_char(a.opens_at, 'HH24:MI') as "opensAt",
         to_char(a.closes_at, 'HH24:MI') as "closesAt", a.max_hours as "maxHours", a.advance_days as "advanceDays",
         a.max_upcoming_per_lot as "maxUpcomingPerLot", a.requires_approval as "requiresApproval",
         a.retired_at as "retiredAt", a.price::float8 as price, a.free_cancel_hours as "freeCancelHours",
         a.late_cancel_percent as "lateCancelPercent"
    from amenities a`;

export const local = (column: string, format: string) => `to_char(${column} at time zone '${TIME_ZONE}', '${format}')`;

/**
 * Estado de una reserva, sin guardarlo: rechazada si la administración la rechazó, cancelada si se
 * canceló, pendiente si pide aprobación y nadie la revisó todavía, y si no, confirmada.
 */
export const bookingState = (b: string, r: string) => `case
    when ${r}.decision = 'rejected' then 'rejected'
    when ${b}.cancelled_at is not null then 'cancelled'
    when ${b}.needs_approval and ${r}.id is null then 'pending'
    else 'confirmed' end`;

/** Si la reserva cuenta como confirmada (no pide aprobación, o la aprobaron). Sin cancelar. */
export const bookingConfirmed = (b: string) => `(${b}.cancelled_at is null and (not ${b}.needs_approval or exists (
    select 1 from amenity_booking_reviews cr where cr.booking_id = ${b}.id and cr.decision = 'approved')))`;

/**
 * Si cancelarla ahora deja el cargo: la reserva tiene precio y plazo, y ya se pasó del plazo para
 * cancelar sin cargo. Una cancelada dice si se canceló tarde (con la hora en que se canceló).
 */
export const lateCancel = (b: string) => `(${b}.price is not null and ${b}.free_cancel_hours is not null
    and coalesce(${b}.cancelled_at, now()) > ${b}.starts_at - make_interval(hours => ${b}.free_cancel_hours))`;

export const BOOKING_SELECT = `
  select b.id, b.amenity_id as "amenityId", a.name as "amenityName", b.lot_id as "lotId", l.code as "lotCode",
         ${local('b.starts_at', 'YYYY-MM-DD')} as date, ${local('b.starts_at', 'HH24:MI')} as "from",
         ${local('b.ends_at', 'HH24:MI')} as until, b.starts_at as "startsAt", b.ends_at as "endsAt", b.note,
         b.booked_by_name as "bookedByName", b.created_at as "createdAt", b.cancelled_at as "cancelledAt",
         b.cancelled_by_name as "cancelledByName", b.cancel_reason as "cancelReason",
         b.needs_approval as "needsApproval", ${bookingState('b', 'r')} as state, b.price::float8 as price,
         b.free_cancel_hours as "freeCancelHours", b.late_cancel_percent as "lateCancelPercent",
         b.starts_at - make_interval(hours => b.free_cancel_hours) as "freeCancelUntil",
         ${lateCancel('b')} as "lateCancel",
         r.reason as "reviewReason", r.reviewed_by_name as "reviewedByName",
         (select e.title from events e where e.booking_id = b.id and e.cancelled_at is null) as "eventTitle"
    from amenity_bookings b
    join amenities a on a.id = b.amenity_id
    join lots l on l.id = b.lot_id
    left join amenity_booking_reviews r on r.booking_id = b.id`;

/** Las UF donde la persona es residente vigente hoy. */
export const myLots = (userParam: string) => `
  select k.lot_id from persons r join lot_links k on k.person_id = r.id
   where r.user_id = ${userParam} and k.kind = any('{${RESIDENT_KINDS.join(',')}}'::text[]) and ${linkIsCurrent('k')}`;

export interface AmenityRow {
  id: string;
  name: string;
  opensAt: string;
  closesAt: string;
  maxHours: number;
  advanceDays: number;
  maxUpcomingPerLot: number;
  requiresApproval: boolean;
  retiredAt: string | null;
  /** Precio por reserva que pasa a las expensas de la UF, o nulo si es sin cargo. */
  price: number | null;
  /** Hasta cuántas horas antes se cancela sin cargo, o nulo si el cargo siempre se anula. */
  freeCancelHours: number | null;
  /** Qué parte del precio paga quien cancela tarde, o nulo si es el precio entero. */
  lateCancelPercent: number | null;
}

export interface SlotInput {
  date: string;
  from: string;
  until: string;
}

/** Código de PostgreSQL cuando una fila choca con una restricción de exclusión. */
const PG_EXCLUSION_VIOLATION = '23P01';

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hoursText = (n: number) => (n === 1 ? '1 hora seguida' : `${n} horas seguidas`);

export async function amenityById(tx: Tx, id: string): Promise<AmenityRow> {
  const { rows } = await tx.query<AmenityRow>(`${AMENITY_SELECT} where a.id = $1`, [id]);
  return rows[0];
}

export async function requireAmenity(tx: Tx, id: string): Promise<AmenityRow> {
  const amenity = await amenityById(tx, id);
  if (!amenity) throw new NotFoundException('El espacio no existe en este barrio.');
  return amenity;
}

export async function bookingById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${BOOKING_SELECT} where b.id = $1`, [id]);
  return rows[0];
}

/**
 * El horario pedido, si respeta el horario del espacio, su largo máximo y la anticipación, y no
 * pasó. No mira si está ocupado: eso depende de si se reserva o se anota en la lista de espera.
 */
export async function slotTimes(tx: Tx, amenity: AmenityRow, input: SlotInput): Promise<{ startsAt: Date; endsAt: Date }> {
  if (amenity.retiredAt) throw new ConflictException('Ese espacio está dado de baja.');
  if (input.from < amenity.opensAt || input.until > amenity.closesAt) {
    throw new ConflictException(`${amenity.name} se puede reservar de ${amenity.opensAt} a ${amenity.closesAt}.`);
  }
  if (minutes(input.until) - minutes(input.from) > amenity.maxHours * 60) {
    throw new ConflictException(`Se puede reservar hasta ${hoursText(amenity.maxHours)}.`);
  }
  const { rows } = await tx.query<{ startsAt: Date; endsAt: Date; past: boolean; tooFar: boolean }>(
    `select s as "startsAt", e as "endsAt", s <= now() as past,
            $1::date > (now() at time zone '${TIME_ZONE}')::date + $4::int as "tooFar"
       from (select ($1::date + $2::time) at time zone '${TIME_ZONE}' as s,
                    ($1::date + $3::time) at time zone '${TIME_ZONE}' as e) t`,
    [input.date, input.from, input.until, amenity.advanceDays],
  );
  if (rows[0].past) throw new ConflictException('Ese horario ya pasó.');
  if (rows[0].tooFar) {
    throw new ConflictException(`Se puede reservar hasta con ${amenity.advanceDays} días de anticipación.`);
  }
  return { startsAt: rows[0].startsAt, endsAt: rows[0].endsAt };
}

/** Si alguna reserva en pie (también una que espera la aprobación) pisa ese horario. */
export async function slotTaken(tx: Tx, amenityId: string, startsAt: Date, endsAt: Date): Promise<boolean> {
  const { rows } = await tx.query(
    `select 1 from amenity_bookings
      where amenity_id = $1 and cancelled_at is null and starts_at < $3 and ends_at > $2 limit 1`,
    [amenityId, startsAt, endsAt],
  );
  return rows.length > 0;
}

/** Las reservas por venir de la UF en ese espacio, o null si todavía puede reservar otra. */
async function upcomingOverLimit(tx: Tx, amenity: AmenityRow, lotId: string): Promise<number | null> {
  const { rows } = await tx.query<{ n: number }>(
    `select count(*)::int as n from amenity_bookings
      where amenity_id = $1 and lot_id = $2 and cancelled_at is null and ends_at > now()`,
    [amenity.id, lotId],
  );
  return rows[0].n >= amenity.maxUpcomingPerLot ? rows[0].n : null;
}

export function limitMessage(n: number, amenity: AmenityRow): string {
  return `La UF ya tiene ${n} ${n === 1 ? 'reserva' : 'reservas'} por venir en ${amenity.name}.`;
}

/** Graba la reserva. Si el espacio pide aprobación, queda pendiente hasta que la revisen. */
export async function insertBooking(
  tx: Tx,
  communityId: string,
  amenity: AmenityRow,
  lotId: string,
  times: { startsAt: Date; endsAt: Date },
  note: string | null,
  userId: string,
  link: ResidentLink,
): Promise<string> {
  const over = await upcomingOverLimit(tx, amenity, lotId);
  if (over !== null) throw new ConflictException(limitMessage(over, amenity));
  const { rows } = await tx
    .query<{ id: string }>(
      `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, note, booked_by,
                                     booked_by_person_id, booked_by_name, needs_approval, price, free_cancel_hours,
                                     late_cancel_percent)
       select $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, a.price, a.free_cancel_hours, a.late_cancel_percent
         from amenities a where a.id = $2
       returning id`,
      [
        communityId,
        amenity.id,
        lotId,
        times.startsAt,
        times.endsAt,
        note,
        userId,
        link.personId,
        link.fullName,
        amenity.requiresApproval,
      ],
    )
    .catch((err: unknown) => {
      // La base no deja grabar dos reservas vigentes que se pisan (restricción de exclusión).
      if (pgErrorCode(err) === PG_EXCLUSION_VIOLATION) throw new ConflictException('Ese horario ya está reservado.');
      throw err;
    });
  // Confirmada desde ya (el espacio no pide aprobación): el precio pasa a la cuenta de la UF.
  if (!amenity.requiresApproval) await chargeBooking(tx, userId, communityId, rows[0].id);
  return rows[0].id;
}

/**
 * Después de cancelar o rechazar una reserva: el horario liberado pasa al primero de la lista de
 * espera que entra (sigue siendo residente, el horario no pasó, nada lo pisa y la UF no llegó a su
 * tope). Se recorre toda la lista, porque una reserva larga puede dejar lugar para más de uno. La
 * llama quien ya tiene el candado del espacio. Devuelve las reservas que armó.
 */
export async function offerFreedSlot(
  tx: Tx,
  communityId: string,
  amenityId: string,
  actorUserId: string,
): Promise<string[]> {
  const given: string[] = [];
  const amenity = await amenityById(tx, amenityId);
  if (amenity.retiredAt) return given;
  const { rows: waiting } = await tx.query<{
    id: string;
    lotId: string;
    joinedBy: string;
    startsAt: Date;
    endsAt: Date;
  }>(
    `select id, lot_id as "lotId", joined_by as "joinedBy", starts_at as "startsAt", ends_at as "endsAt"
       from amenity_waitlist
      where amenity_id = $1 and left_at is null and booking_id is null and starts_at > now()
      order by created_at, id`,
    [amenityId],
  );
  for (const entry of waiting) {
    if (await slotTaken(tx, amenityId, entry.startsAt, entry.endsAt)) continue;
    const link = await residentLink(tx, entry.joinedBy, entry.lotId);
    if (!link) continue;
    if ((await upcomingOverLimit(tx, amenity, entry.lotId)) !== null) continue;
    const bookingId = await insertBooking(
      tx,
      communityId,
      amenity,
      entry.lotId,
      entry,
      'De la lista de espera',
      entry.joinedBy,
      link,
    );
    await tx.query('update amenity_waitlist set booking_id = $2 where id = $1', [entry.id, bookingId]);
    await writeAudit(tx, {
      actorUserId,
      communityId,
      action: 'booking.from_waitlist',
      entity: 'amenity_booking',
      entityId: bookingId,
      detail: { bookingId, waitlistId: entry.id, amenityId, lotId: entry.lotId },
    });
    given.push(bookingId);
  }
  return given;
}
