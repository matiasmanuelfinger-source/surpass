'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote, HourInput, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { eventDayText, inviteMessage, parseGuestList } from '@/lib/events';
import { EVENT_STATE_LABEL, formatDocument, formatTime } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Booking, CommunityEvent, PortalLot } from '@/lib/types';
import { whatsappLink } from '@/lib/whatsapp';

const STATE_TAG: Record<CommunityEvent['state'], string> = {
  upcoming: 'dorada',
  open: 'verde',
  ended: '',
  cancelled: 'roja',
};
const COMING: CommunityEvent['state'][] = ['upcoming', 'open'];

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

export function EventsView({
  communityId,
  communityName,
  lots,
  lot,
  today,
  path,
  bookings,
  initial,
}: {
  communityId: string;
  communityName: string;
  lots: PortalLot[];
  lot: PortalLot;
  today: string;
  path: string;
  bookings: Booking[];
  initial: CommunityEvent[];
}) {
  const id = useId();
  // Cada tanto se vuelve a preguntar: así se ve quién va llegando.
  const { data, stale, refresh } = useLive<CommunityEvent[]>(path, initial, 10_000);
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const coming = data.filter((e) => COMING.includes(e.state));
  const past = data.filter((e) => !COMING.includes(e.state));

  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void form.run(async () => {
      setNotice(null);
      const made = await api<CommunityEvent>('POST', path, {
        title: text(values, 'title'),
        date: text(values, 'date'),
        timeFrom: text(values, 'timeFrom'),
        timeUntil: text(values, 'timeUntil'),
        notes: text(values, 'notes'),
        guests: parseGuestList(text(values, 'guests')),
        bookingId: text(values, 'bookingId') || null,
      });
      setNotice(
        `Listo: ${made.title}, el ${eventDayText(made.date)}, con ${made.guests.length} ${made.guests.length === 1 ? 'invitado' : 'invitados'}. La guardia ya tiene la lista.`,
      );
      setFormKey((k) => k + 1);
      await refresh();
    });
  }

  // Al elegir una reserva, el día y el horario del evento pasan a ser los de la reserva.
  function pickPlace(event: React.ChangeEvent<HTMLSelectElement>) {
    const booking = bookings.find((b) => b.id === event.target.value);
    if (!booking) return;
    const fields = event.target.form!.elements;
    (fields.namedItem('date') as HTMLInputElement).value = booking.date;
    (fields.namedItem('timeFrom') as HTMLInputElement).value = booking.from;
    (fields.namedItem('timeUntil') as HTMLInputElement).value = booking.until;
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Eventos</h1>
          <p>
            UF {lot.code}
            {lot.block ? `, ${lot.block}` : ''}. Armá la lista de un festejo: la guardia deja entrar a tus invitados sin
            llamarte, desde un rato antes de que empiece (lo fija la administración del barrio) hasta que termina.
          </p>
        </div>
      </div>

      {lots.length > 1 && (
        <nav className="pestanas" aria-label="Tus UF">
          {lots.map((option) => (
            <Link
              key={option.lotId}
              href={`?lote=${option.lotId}`}
              aria-current={option.lotId === lot.lotId ? 'page' : undefined}
            >
              UF {option.code}
            </Link>
          ))}
        </nav>
      )}

      <NewItem label="Armar un evento" open={coming.length === 0}>
        <form key={formKey} className="ficha" aria-labelledby={`${id}-titulo`} onSubmit={create}>
          <h2 id={`${id}-titulo`}>Armar un evento</h2>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-que`}>Qué se festeja</label>
                <input id={`${id}-que`} name="title" maxLength={120} required placeholder="Cumpleaños de Sofi" />
              </div>
            </div>
            {bookings.length > 0 && (
              <div className="ficha-fila">
                <div className="campo">
                  <label htmlFor={`${id}-donde`}>Dónde</label>
                  <select
                    id={`${id}-donde`}
                    name="bookingId"
                    defaultValue=""
                    onChange={pickPlace}
                    aria-describedby={`${id}-donde-ayuda`}
                  >
                    <option value="">En la UF</option>
                    {bookings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.amenityName}, {eventDayText(b.date)} de {b.from} a {b.until}
                      </option>
                    ))}
                  </select>
                  <small id={`${id}-donde-ayuda`} className="apagado">
                    En un espacio común, el evento va dentro del horario de tu reserva.
                  </small>
                </div>
              </div>
            )}
            <div className="ficha-fila">
              <div className="campo angosto">
                <label htmlFor={`${id}-dia`}>Día</label>
                <input id={`${id}-dia`} name="date" type="date" required defaultValue={today} min={today} />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-desde`}>Desde la hora</label>
                <HourInput id={`${id}-desde`} name="timeFrom" required defaultValue="20:00" />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-hasta`}>Hasta la hora</label>
                <HourInput
                  id={`${id}-hasta`}
                  name="timeUntil"
                  required
                  defaultValue="23:59"
                  aria-describedby={`${id}-hasta-ayuda`}
                />
              </div>
            </div>
            <small id={`${id}-hasta-ayuda`} className="apagado">
              Si termina pasada la medianoche, poné esa hora de fin: se entiende que es del día siguiente.
            </small>
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-lista`}>Invitados</label>
                <textarea
                  id={`${id}-lista`}
                  name="guests"
                  rows={6}
                  aria-describedby={`${id}-lista-ayuda`}
                  placeholder={'Ana Gómez 30.111.222\nBeto Pérez'}
                />
                <small id={`${id}-lista-ayuda`}>
                  Una persona por renglón, con su DNI al final si lo sabés. También podés pegar la lista. Si falta el
                  DNI, la guardia anota el que muestren en la puerta.
                </small>
              </div>
            </div>
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-notas`}>Indicaciones para la guardia (opcional)</label>
                <input id={`${id}-notas`} name="notes" maxLength={300} placeholder="Los autos quedan en la calle" />
              </div>
            </div>
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Armando…' : 'Armar el evento'}
              </button>
            </div>
          </div>
        </form>
      </NewItem>

      {stale && (
        <p className="aviso nota" role="status">
          Sin conexión con el servidor. Lo que ves puede estar desactualizado.
        </p>
      )}
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <section className="seccion" aria-labelledby={`${id}-proximos`}>
        <h2 id={`${id}-proximos`}>Próximos ({coming.length})</h2>
        {coming.length === 0 ? (
          <div className="vacio">
            <strong>No tenés eventos armados para la UF {lot.code}</strong>
            Cargá uno con el formulario de arriba: la lista le llega a la guardia en el momento.
          </div>
        ) : (
          coming.map((event) => (
            <EventCard
              key={event.id}
              event={event}
              communityId={communityId}
              communityName={communityName}
              onChange={async (message) => {
                setNotice(message);
                await refresh();
              }}
            />
          ))
        )}
      </section>

      {past.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-anteriores`}>
          <h2 id={`${id}-anteriores`}>Anteriores y cancelados</h2>
          {past.map((event) => (
            <EventCard
              key={event.id}
              event={event}
              communityId={communityId}
              communityName={communityName}
              onChange={async (message) => {
                setNotice(message);
                await refresh();
              }}
            />
          ))}
        </section>
      )}
    </>
  );
}

function EventCard({
  event,
  communityId,
  communityName,
  onChange,
}: {
  event: CommunityEvent;
  communityId: string;
  communityName: string;
  onChange: (message: string) => Promise<void>;
}) {
  const id = useId();
  const action = useSubmit();
  const [listKey, setListKey] = useState(0);
  const base = `/communities/${communityId}/events/${event.id}`;
  const arrived = event.guests.filter((g) => g.arrivedAt !== null).length;
  const label = `${event.title}, ${eventDayText(event.date)}`;

  function addGuests(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const guests = parseGuestList(text(new FormData(e.currentTarget), 'guests'));
    void action.run(async () => {
      await api('POST', `${base}/guests`, { guests });
      setListKey((k) => k + 1);
      await onChange(
        `${guests.length === 1 ? `${guests[0].fullName} quedó` : `Quedaron ${guests.length} invitados más`} en la lista de ${event.title}.`,
      );
    });
  }

  return (
    <article className={`obra evento ${event.state}`} aria-label={`Evento ${label}`}>
      <div className="obra-cabeza">
        <h3>{event.title}</h3>
        <span className={`etiqueta ${STATE_TAG[event.state]}`}>{EVENT_STATE_LABEL[event.state]}</span>
      </div>
      <p>
        {event.place ? `${event.place} (UF ${event.lotCode})` : `UF ${event.lotCode}`} · {eventDayText(event.date)} de{' '}
        {event.timeFrom} a {event.timeUntil} · armado por {event.createdByName}
      </p>
      {event.bookingCancelled && event.state !== 'cancelled' && (
        <p className="aviso error" role="status">
          La administración canceló la reserva del {event.place}. Fijate en Reservas el motivo.
        </p>
      )}
      {event.notes && (
        <p className="apagado">
          <strong>Para la guardia:</strong> {event.notes}
        </p>
      )}

      <table className="obra-personal" aria-label={`Invitados a ${label}`}>
        <caption>
          {event.guests.length} {event.guests.length === 1 ? 'invitado' : 'invitados'}
          {arrived > 0 && ` · ${arrived} ya ${arrived === 1 ? 'llegó' : 'llegaron'}`}
        </caption>
        <thead>
          <tr>
            <th>Nombre</th>
            <th>Documento</th>
            <th>Llegó</th>
            {event.canManage && <th className="ancha">Acciones</th>}
          </tr>
        </thead>
        <tbody>
          {event.guests.length === 0 && (
            <tr>
              <td colSpan={event.canManage ? 4 : 3} className="apagado">
                Todavía no hay invitados en la lista.
              </td>
            </tr>
          )}
          {event.guests.map((guest) => (
            <tr key={guest.id}>
              <td>{guest.fullName}</td>
              <td>
                {guest.documentNumber ? (
                  formatDocument(guest.documentNumber)
                ) : (
                  <span className="apagado">Lo anota la guardia</span>
                )}
              </td>
              <td>
                {guest.arrivedAt ? `A las ${formatTime(guest.arrivedAt)}` : <span className="apagado">Todavía no</span>}
              </td>
              {event.canManage && (
                <td>
                  <ConfirmButton
                    label={`Quitar a ${guest.fullName}`}
                    confirmLabel={`Sí, quitar a ${guest.fullName}`}
                    disabled={action.pending}
                    onConfirm={() =>
                      void action.run(async () => {
                        await api('POST', `${base}/guests/${guest.id}/remove`);
                        await onChange(`${guest.fullName} ya no está en la lista de ${event.title}.`);
                      })
                    }
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {event.canManage && (
        <form
          key={listKey}
          className="ficha-fila obra-sumar"
          onSubmit={addGuests}
          aria-label={`Sumar invitados a ${label}`}
        >
          <div className="campo">
            <label htmlFor={`${id}-mas`}>Sumar invitados</label>
            <textarea
              id={`${id}-mas`}
              name="guests"
              rows={2}
              required
              placeholder="Una persona por renglón, con su DNI si lo sabés"
            />
          </div>
          <div className="campo angosto al-pie">
            <button type="submit" className="boton" disabled={action.pending}>
              Sumar a la lista
            </button>
          </div>
        </form>
      )}

      <ErrorNote message={action.error} />

      {event.canManage && (
        <span className="acciones">
          <a
            className="boton chico dorado"
            href={whatsappLink(null, inviteMessage(event, communityName))}
            target="_blank"
            rel="noreferrer"
          >
            Avisar a los invitados por WhatsApp
          </a>
          <ConfirmButton
            label="Cancelar el evento"
            confirmLabel="Sí, cancelar el evento"
            disabled={action.pending}
            onConfirm={() =>
              void action.run(async () => {
                await api('POST', `${base}/cancel`);
                await onChange(`Cancelaste ${event.title}. La guardia ya no deja entrar a nadie por la lista.`);
              })
            }
          />
        </span>
      )}
    </article>
  );
}
