'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { dayOf, formatDate, formatDayTime, formatMoney, freeSlots, halfHourSlots } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Amenity, AmenityDay, Booking, WaitlistEntry } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const tomorrow = () => dayOf(new Date(Date.now() + 86_400_000));

export function BookingsView({
  communityId,
  amenities,
  lots,
  mine,
  waits,
}: {
  communityId: string;
  amenities: Amenity[];
  lots: { id: string; code: string }[];
  mine: Booking[];
  waits: WaitlistEntry[];
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const form = useSubmit();
  const [amenityId, setAmenityId] = useState(amenities[0]?.id ?? '');
  const [date, setDate] = useState(tomorrow);
  const [notice, setNotice] = useState<string | null>(null);
  const amenity = amenities.find((a) => a.id === amenityId) ?? null;
  const day = useLive<AmenityDay | null>(
    amenity && date ? `${base}/amenities/${amenity.id}/day?date=${date}` : null,
    null,
    15_000,
    { immediate: true },
  );
  // Mientras llega lo del día elegido, no se muestra lo de otro espacio u otro día.
  const shown = day.data && day.data.amenity.id === amenityId && day.data.date === date ? day.data : null;
  const slots = amenity ? halfHourSlots(amenity.opensAt, amenity.closesAt) : [];
  const now = new Date().toISOString();
  const upcoming = mine.filter((b) => !b.cancelledAt && b.endsAt > now).reverse();
  const past = mine.filter((b) => b.cancelledAt || b.endsAt <= now);
  const waiting = waits.filter((w) => w.state === 'waiting');
  const leaving = useSubmit();

  function book(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!amenity) return;
    const data = new FormData(event.currentTarget);
    // «Anotarme en la lista de espera» manda lo mismo a la lista, para un horario ocupado.
    const wait = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'wait';
    void form.run(async () => {
      setNotice(null);
      const slot = { lotId: text(data, 'lotId'), date, from: text(data, 'from'), until: text(data, 'until') };
      if (wait) {
        const entry = await api<WaitlistEntry>('POST', `${base}/amenities/${amenity.id}/waitlist`, slot);
        setNotice(
          `Te anotaste en la lista de espera de ${entry.amenityName} el ${formatDate(entry.date)} de ${entry.from} a ${entry.until}. Estás en el lugar ${entry.position}: si se libera, la reserva te llega sola.`,
        );
        router.refresh();
        return;
      }
      const made = await api<Booking>('POST', `${base}/amenities/${amenity.id}/bookings`, {
        ...slot,
        note: text(data, 'note'),
      });
      setNotice(
        made.state === 'pending'
          ? `Pediste ${made.amenityName} el ${formatDate(made.date)} de ${made.from} a ${made.until}. Queda pendiente hasta que la administración la apruebe.`
          : `Reservaste ${made.amenityName} el ${formatDate(made.date)} de ${made.from} a ${made.until}.`,
      );
      void day.refresh();
      router.refresh();
    });
  }

  if (lots.length === 0 || amenities.length === 0) {
    return (
      <>
        <div className="encabezado">
          <h1>Reservas</h1>
        </div>
        <div className="vacio">
          <strong>
            {lots.length === 0 ? 'Tu cuenta no está unida a una UF vigente' : 'Todavía no hay espacios para reservar'}
          </strong>
          {lots.length === 0
            ? 'Pedile a la administración que revise tus datos en el padrón.'
            : 'Cuando la administración cargue el SUM, las canchas o la parrilla, los vas a ver acá.'}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reservas</h1>
          <p>Elegí el espacio y el día, mirá qué horarios están libres y reservá para tu UF.</p>
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <form className="ficha" aria-labelledby={`${id}-reservar`} onSubmit={book}>
        <h2 id={`${id}-reservar`}>Reservar</h2>
        <div className="ficha-campos">
          <div className="ficha-fila">
            <div className="campo">
              <label htmlFor={`${id}-espacio`}>Espacio</label>
              <select id={`${id}-espacio`} value={amenityId} onChange={(e) => setAmenityId(e.target.value)}>
                {amenities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-dia`}>Día</label>
              <input
                id={`${id}-dia`}
                type="date"
                required
                value={date}
                min={dayOf(new Date())}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
          </div>
          {amenity && (
            <p className="apagado">
              {amenity.description && `${amenity.description}. `}
              Abre de {amenity.opensAt} a {amenity.closesAt}. Hasta {amenity.maxHours}{' '}
              {amenity.maxHours === 1 ? 'hora' : 'horas'} por reserva, con hasta {amenity.advanceDays} días de
              anticipación.{amenity.requiresApproval && ' Cada reserva la aprueba la administración.'}
              {amenity.price !== null &&
                ` Cuesta ${formatMoney(amenity.price)}, que se carga a las expensas de la UF${
                  amenity.requiresApproval ? ' cuando la aprueban' : ''
                }; ${
                  amenity.freeCancelHours === null
                    ? 'si la cancelás, se anula'
                    : `si la cancelás hasta ${amenity.freeCancelHours} ${amenity.freeCancelHours === 1 ? 'hora' : 'horas'} antes, se anula; después, ${
                        amenity.lateCancelPercent !== null ? `se cobra el ${amenity.lateCancelPercent} %` : 'queda'
                      }`
                }.`}
            </p>
          )}

          <section className="lecturas-dia" aria-label={`Horarios del ${formatDate(date)}`}>
            {!shown ? (
              <p className="apagado">Buscando los horarios…</p>
            ) : (
              <>
                <p>
                  <strong>Libre: </strong>
                  {freeSlots(shown.amenity.opensAt, shown.amenity.closesAt, shown.bookings)
                    .map((s) => `${s.from} a ${s.until}`)
                    .join(', ') || 'nada, está todo reservado.'}
                </p>
                {shown.bookings.length > 0 && (
                  <ul className="horarios-ocupados">
                    {shown.bookings.map((b) => (
                      <li key={b.id}>
                        {b.from} a {b.until}: {b.mine ? `tu reserva (UF ${b.lotCode}, ${b.bookedByName})` : 'reservado'}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <div className="ficha-fila">
            {lots.length > 1 ? (
              <div className="campo angosto">
                <label htmlFor={`${id}-uf`}>UF</label>
                <select id={`${id}-uf`} name="lotId" defaultValue={lots[0].id}>
                  {lots.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <input type="hidden" name="lotId" value={lots[0].id} />
            )}
            <div className="campo angosto">
              <label htmlFor={`${id}-desde`}>Desde</label>
              <select id={`${id}-desde`} name="from" required key={`desde-${amenityId}`} defaultValue="">
                <option value="" disabled>
                  Elegí
                </option>
                {slots.slice(0, -1).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-hasta`}>Hasta</label>
              <select id={`${id}-hasta`} name="until" required key={`hasta-${amenityId}`} defaultValue="">
                <option value="" disabled>
                  Elegí
                </option>
                {slots.slice(1).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo">
              <label htmlFor={`${id}-nota`}>Para qué (opcional)</label>
              <input id={`${id}-nota`} name="note" maxLength={200} placeholder="Cumpleaños, asado con amigos" />
            </div>
          </div>
          <ErrorNote message={form.error} />
          <div className="acciones">
            <button type="submit" className="boton grande" disabled={form.pending}>
              {form.pending ? 'Reservando…' : 'Reservar'}
            </button>
            <button type="submit" value="wait" className="boton secundario" disabled={form.pending}>
              Anotarme en la lista de espera
            </button>
          </div>
        </div>
      </form>

      {waiting.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-espera`}>
          <h2 id={`${id}-espera`}>Lista de espera ({waiting.length})</h2>
          <ul className="adentro">
            {waiting.map((w) => (
              <li key={w.id}>
                <div>
                  <strong>
                    {w.amenityName}, {formatDate(w.date)} de {w.from} a {w.until}
                  </strong>
                  <span className="apagado">
                    Lugar {w.position} en la lista. Si se libera, la reserva te llega sola.
                  </span>
                </div>
                <button
                  type="button"
                  className="boton chico secundario"
                  aria-label={`Salir de la lista de espera de ${w.amenityName} de ${w.from} a ${w.until}`}
                  disabled={leaving.pending}
                  onClick={() =>
                    void leaving.run(async () => {
                      await api('POST', `${base}/waitlist/${w.id}/leave`);
                      setNotice(`Saliste de la lista de espera de ${w.amenityName}.`);
                      router.refresh();
                    })
                  }
                >
                  Salir de la lista
                </button>
              </li>
            ))}
          </ul>
          <ErrorNote message={leaving.error} />
        </section>
      )}

      <section className="seccion" aria-labelledby={`${id}-mias`}>
        <h2 id={`${id}-mias`}>Mis reservas ({upcoming.length})</h2>
        {upcoming.length === 0 ? (
          <p className="apagado">No tenés reservas por venir.</p>
        ) : (
          upcoming.map((b) => (
            <MyBooking
              key={b.id}
              booking={b}
              base={base}
              onDone={(message) => {
                setNotice(message);
                void day.refresh();
              }}
            />
          ))
        )}
      </section>

      {past.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-pasadas`}>
          <h2 id={`${id}-pasadas`}>Últimos 30 días</h2>
          <ul className="adentro">
            {past.map((b) => (
              <li key={b.id}>
                <div>
                  <strong>
                    {b.amenityName}, {formatDate(b.date)} de {b.from} a {b.until}
                  </strong>
                  {b.state === 'rejected' ? (
                    <span className="apagado">
                      Rechazada por {b.reviewedByName}: {b.reviewReason}
                    </span>
                  ) : (
                    b.cancelledAt && (
                      <span className="apagado">
                        Cancelada por {b.cancelledByName}
                        {b.cancelReason && `: ${b.cancelReason}`}
                      </span>
                    )
                  )}
                </div>
                <span className={`etiqueta ${b.cancelledAt ? 'roja' : 'verde'}`}>
                  {b.state === 'rejected' ? 'Rechazada' : b.cancelledAt ? 'Cancelada' : 'Usada'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function MyBooking({ booking, base, onDone }: { booking: Booking; base: string; onDone: (message: string) => void }) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [asking, setAsking] = useState(false);
  const title = `${booking.amenityName}, ${formatDate(booking.date)} de ${booking.from} a ${booking.until}`;

  function cancel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = text(new FormData(event.currentTarget), 'reason');
    void action.run(async () => {
      await api('POST', `${base}/bookings/${booking.id}/cancel`, { reason });
      onDone(`Cancelaste la reserva de ${title}.`);
      router.refresh();
    });
  }

  return (
    <article className="obra reserva" aria-label={`Reserva de ${title}`}>
      <h3>{title}</h3>
      {booking.state === 'pending' && <span className="etiqueta dorada">Espera la aprobación</span>}
      <p className="apagado">
        UF {booking.lotCode}, la hizo {booking.bookedByName}
        {booking.note && `. ${booking.note}`}
        {booking.price !== null && `. ${formatMoney(booking.price)} a las expensas`}
      </p>
      {booking.price !== null && booking.freeCancelUntil && (
        <p className={booking.lateCancel ? 'aviso nota' : 'apagado'}>
          {booking.lateCancel
            ? booking.lateCancelPercent !== null
              ? `Ya pasó el plazo para cancelar sin cargo: si la cancelás, se cobra el ${booking.lateCancelPercent} % en las expensas.`
              : 'Ya pasó el plazo para cancelar sin cargo: si la cancelás, el cargo queda en las expensas.'
            : `Se cancela sin cargo hasta el ${formatDayTime(booking.freeCancelUntil)}.`}
        </p>
      )}
      {booking.eventTitle ? (
        <p>
          Evento: {booking.eventTitle}. Para cancelar la reserva, cancelá primero el evento en Eventos.
        </p>
      ) : asking ? (
        <form className="ficha-fila obra-sumar" aria-label={`Cancelar la reserva de ${title}`} onSubmit={cancel}>
          <div className="campo">
            <label htmlFor={`${id}-motivo`}>Motivo (opcional)</label>
            <input id={`${id}-motivo`} name="reason" maxLength={300} />
          </div>
          <div className="campo angosto al-pie acciones">
            <button type="submit" className="boton chico peligro" disabled={action.pending}>
              Cancelar la reserva
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setAsking(false)}>
              No, dejarla
            </button>
          </div>
        </form>
      ) : (
        <div className="acciones">
          <button type="button" className="boton chico secundario" onClick={() => setAsking(true)}>
            Cancelar
          </button>
        </div>
      )}
      <ErrorNote message={action.error} />
    </article>
  );
}
