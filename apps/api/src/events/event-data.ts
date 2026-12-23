import { ConflictException, NotFoundException } from '@nestjs/common';
import { hostIsCurrent } from '../authorizations/authorization-data';
import { Tx } from '../db/database';
import { TIME_ZONE, isEffective } from '../guard/guard-data';
import { ruleSql } from '../platform/access-rules';

/** Cuánto antes del comienzo ya se deja entrar a los invitados: lo fija cada barrio (de fábrica, una hora). */
export const earlyEntry = (e: string) => `make_interval(mins => ${ruleSql('eventEarlyEntryMinutes', `${e}.community_id`)})`;

/** Un horario en hora de Argentina, para leerlo en la pantalla. */
const local = (column: string, format: string) => `to_char(${column} at time zone '${TIME_ZONE}', '${format}')`;

/**
 * Estado del evento según el reloj de la base: `open` desde el rato antes del comienzo que fija el barrio hasta el
 * final, que es cuando el puesto deja entrar a los invitados.
 */
export const eventState = (e: string) => `case
    when ${e}.cancelled_at is not null then 'cancelled'
    when now() >= ${e}.ends_at then 'ended'
    when now() < ${e}.starts_at - ${earlyEntry(e)} then 'upcoming'
    else 'open' end`;

/**
 * Si un invitado puede entrar ahora. El orden importa: se informa el primer motivo que lo frena.
 * Como una autorización, el evento vale mientras quien lo armó siga siendo residente de la UF.
 */
export const guestState = (e: string) => `case
    when ${e}.cancelled_at is not null then 'cancelled'
    when now() >= ${e}.ends_at then 'ended'
    when not ${hostIsCurrent(e)} then 'host_gone'
    when now() < ${e}.starts_at - ${earlyEntry(e)} then 'upcoming'
    else 'valid' end`;

export type EventState = 'upcoming' | 'open' | 'ended' | 'cancelled';
export type GuestState = 'valid' | 'upcoming' | 'ended' | 'cancelled' | 'host_gone';

/** Invitados en la lista, en el orden en que se cargaron, con la hora en que llegaron. */
const GUESTS = `coalesce((
    select json_agg(json_build_object(
             'id', g.id, 'fullName', g.full_name, 'documentNumber', g.document_number,
             'arrivedAt', (select min(m.occurred_at) from movements m
                            where m.event_guest_id = g.id and m.direction = 'entry' and ${isEffective('m')}))
           order by g.seq)
      from event_guests g where g.event_id = e.id and g.removed_at is null), '[]'::json)`;

/** El evento con su lista, tal como lo ven el residente y el puesto. */
export const EVENT_SELECT = `
  select e.id, e.lot_id as "lotId", l.code as "lotCode", e.title,
         ${local('e.starts_at', 'YYYY-MM-DD')} as date, ${local('e.starts_at', 'HH24:MI')} as "timeFrom",
         ${local('e.ends_at', 'HH24:MI')} as "timeUntil", e.starts_at as "startsAt", e.ends_at as "endsAt",
         e.notes, e.created_by_user_id as "createdByUserId", e.created_by_name as "createdByName",
         e.cancelled_at as "cancelledAt", ${eventState('e')} as state, ${hostIsCurrent('e')} as "hostCurrent",
         e.booking_id as "bookingId", ea.name as place, eb.cancelled_at is not null as "bookingCancelled",
         ${GUESTS} as guests
    from events e
    join lots l on l.id = e.lot_id
    left join amenity_bookings eb on eb.id = e.booking_id
    left join amenities ea on ea.id = eb.amenity_id`;

/**
 * Eventos que le importan hoy al puesto: no cancelados, sin terminar, que empiezan hoy o antes, o
 * cuyos invitados ya pueden entrar (un evento que empieza pasada la medianoche se ve desde antes).
 */
export const GUARD_EVENT_WINDOW = (e: string, now = 'now()') => `${e}.cancelled_at is null and ${e}.ends_at > ${now}
  and ((${e}.starts_at at time zone '${TIME_ZONE}')::date <= (${now} at time zone '${TIME_ZONE}')::date
       or ${now} >= ${e}.starts_at - ${earlyEntry(e)})`;

/** Invitado tal como lo ve el puesto al buscarlo. */
export const GUARD_GUEST_SELECT = `
  select g.id as "guestId", g.full_name as "fullName", g.document_number as "documentNumber",
         e.id as "eventId", e.lot_id as "lotId", l.code as "lotCode", e.title, e.notes,
         e.created_by_name as "createdByName", ${local('e.starts_at', 'YYYY-MM-DD')} as date,
         ${local('e.starts_at', 'HH24:MI')} as "timeFrom", ${local('e.ends_at', 'HH24:MI')} as "timeUntil",
         ${guestState('e')} as state,
         (select a.name from amenity_bookings b join amenities a on a.id = b.amenity_id where b.id = e.booking_id) as place
    from event_guests g
    join events e on e.id = g.event_id
    join lots l on l.id = e.lot_id`;

interface GuestRow {
  guestId: string;
  documentNumber: string | null;
  lotId: string;
  lotCode: string;
  removed: boolean;
  state: GuestState;
  from: string;
  until: string;
  /** Desde qué hora deja entrar el puesto, según el barrio. */
  entryFrom: string;
}

/**
 * El invitado con el que se quiere registrar un ingreso, si ahora puede entrar a esa UF con ese
 * documento. Si no, el motivo, para que el guardia lo lea tal cual. Un invitado sin documento en
 * la lista entra con el que muestra en la puerta.
 */
export async function usableEventGuest(
  tx: Tx,
  guestId: string,
  lotId: string,
  documentNumber: string | null,
): Promise<{ id: string }> {
  const { rows } = await tx.query<GuestRow>(
    `select g.id as "guestId", g.document_number as "documentNumber", e.lot_id as "lotId", l.code as "lotCode",
            g.removed_at is not null as removed, ${guestState('e')} as state,
            ${local('e.starts_at', 'HH24:MI "del" DD/MM/YYYY')} as "from",
            ${local('e.ends_at', 'HH24:MI "del" DD/MM/YYYY')} as until,
            ${local(`(e.starts_at - ${earlyEntry('e')})`, 'HH24:MI')} as "entryFrom"
       from event_guests g join events e on e.id = g.event_id join lots l on l.id = e.lot_id
      where g.id = $1`,
    [guestId],
  );
  const guest = rows[0];
  const refuse = (message: string) => new ConflictException({ code: 'event_refused', message });
  if (!guest) throw new NotFoundException('Esa persona no figura en ningún evento de este barrio.');
  if (guest.removed) throw refuse('Esa persona ya no está en la lista del evento.');
  if (guest.state === 'cancelled') throw refuse('El evento se canceló: no entra nadie por él.');
  if (guest.lotId !== lotId) throw refuse(`Ese evento es en la UF ${guest.lotCode}.`);
  if (guest.documentNumber && guest.documentNumber !== documentNumber) {
    throw refuse('El documento no coincide con el que cargó quien invita.');
  }
  switch (guest.state) {
    case 'ended':
      throw refuse(`El evento terminó a las ${guest.until}.`);
    case 'host_gone':
      throw refuse('Quien armó el evento ya no es residente de la UF: consultá a la UF.');
    case 'upcoming':
      throw refuse(`El evento empieza a las ${guest.from}. Se puede entrar desde las ${guest.entryFrom}.`);
  }
  return { id: guest.guestId };
}
