import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { EVENT_STATE_LABEL, can, formatDate, formatDocument, formatTime } from '@/lib/labels';
import { eventDayText } from '@/lib/events';
import type { CommunityEvent, CommunityEventList } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Eventos del barrio' };

const STATE_TAG: Record<CommunityEvent['state'], string> = {
  upcoming: 'dorada',
  open: 'verde',
  ended: '',
  cancelled: 'roja',
};

type Asked = { desde?: string; hasta?: string };

/**
 * Los festejos que armaron los vecinos en todo el barrio, para la administración, su personal y el
 * jefe de seguridad: qué día, de qué UF, cuántos invitados y cuántos llegaron. Solo se leen: los
 * arma y los cambia el residente desde el portal.
 */
export default async function CommunityEventsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<Asked>;
}) {
  const { communityId } = await params;
  const asked = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.allEvents(community.actions)) notFound();

  const value = (name: keyof Asked) => (typeof asked[name] === 'string' ? asked[name].trim() : '');
  const query = new URLSearchParams();
  if (value('desde')) query.set('from', value('desde'));
  if (value('hasta')) query.set('to', value('hasta'));
  const result = await apiSearch<CommunityEventList>(
    `/communities/${communityId}/events${query.size > 0 ? `?${query}` : ''}`,
  );

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Eventos del barrio</h1>
          <p>Los festejos que armaron los vecinos desde el portal, con su lista de invitados.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>Los arma y los cambia cada vecino; acá se ven para organizar la guardia. Sin fechas, se ven los de hoy y los próximos 30 días.</p>
          </details>
        </div>
      </div>

      <form className="filtros" method="get" aria-label="Elegir el período de los eventos">
        <div className="campo angosto">
          <label htmlFor="eventos-desde">Desde</label>
          <input id="eventos-desde" type="date" name="desde" defaultValue={value('desde')} />
        </div>
        <div className="campo angosto">
          <label htmlFor="eventos-hasta">Hasta</label>
          <input id="eventos-hasta" type="date" name="hasta" defaultValue={value('hasta')} />
        </div>
        <button type="submit" className="boton">
          Ver
        </button>
      </form>

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar en ese período. {result.error}
        </p>
      ) : (
        <EventTable list={result.data} />
      )}
    </>
  );
}

function EventTable({ list }: { list: CommunityEventList }) {
  const period = `del ${formatDate(list.from)} al ${formatDate(list.to)}`;
  if (list.events.length === 0) {
    return (
      <div className="vacio">
        <strong>No hay eventos {period}</strong>
        Cuando un vecino arme uno desde el portal, aparece acá. Probá con otro período para ver los anteriores.
      </div>
    );
  }
  const live = list.events.filter((e) => e.state !== 'cancelled');
  const guests = live.reduce((sum, e) => sum + e.guests.length, 0);
  return (
    <>
      <p className="apagado">
        {live.length} {live.length === 1 ? 'evento' : 'eventos'} {period}, con {guests}{' '}
        {guests === 1 ? 'invitado' : 'invitados'} en total
        {live.length < list.events.length &&
          ` (sin contar ${list.events.length - live.length} cancelado${list.events.length - live.length === 1 ? '' : 's'})`}
        .
      </p>
      <div className="tabla-caja">
        <table aria-label={`Eventos ${period}`}>
          <thead>
            <tr>
              <th>Día</th>
              <th>Horario</th>
              <th>UF</th>
              <th className="ancha">Evento</th>
              <th>Invitados</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {list.events.map((event) => (
              <EventRow key={event.id} event={event} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function EventRow({ event }: { event: CommunityEvent }) {
  const arrived = event.guests.filter((g) => g.arrivedAt !== null).length;
  return (
    <tr aria-label={`Evento ${event.title}, UF ${event.lotCode}`}>
      <td>{eventDayText(event.date)}</td>
      <td>
        {event.timeFrom} a {event.timeUntil}
      </td>
      <td>{event.lotCode}</td>
      <td>
        <strong>{event.title}</strong>
        <div className="apagado">Lo armó {event.createdByName}</div>
        {event.place && <div className="apagado">En el {event.place}</div>}
        {event.notes && (
          <div className="apagado">
            <strong>Para la guardia:</strong> {event.notes}
          </div>
        )}
        {event.guests.length > 0 && (
          <details className="evento-lista">
            <summary>Ver la lista</summary>
            <ul>
              {event.guests.map((guest) => (
                <li key={guest.id}>
                  {guest.fullName}
                  {guest.documentNumber && (
                    <span className="apagado"> · DNI {formatDocument(guest.documentNumber)}</span>
                  )}
                  {guest.arrivedAt && <span> · llegó a las {formatTime(guest.arrivedAt)}</span>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </td>
      <td>
        {event.guests.length}
        {arrived > 0 && (
          <div className="apagado">
            {arrived} {arrived === 1 ? 'llegó' : 'llegaron'}
          </div>
        )}
      </td>
      <td>
        <span className={`etiqueta ${STATE_TAG[event.state]}`}>{EVENT_STATE_LABEL[event.state]}</span>
        {!event.hostCurrent && event.state !== 'cancelled' && (
          <div className="apagado">Quien lo armó ya no es residente: la guardia no deja entrar a la lista.</div>
        )}
      </td>
    </tr>
  );
}
