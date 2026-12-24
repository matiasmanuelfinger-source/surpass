'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote, HourInput, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatDate, formatMoney, parseMoney } from '@/lib/labels';
import type { Amenity, Booking, WaitlistEntry } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const number = (data: FormData, name: string) => Number(text(data, name));

/** Horario y límites de un espacio, los mismos campos para darlo de alta y para cambiarlo. */
function SettingsFields({ prefix, amenity }: { prefix: string; amenity?: Amenity }) {
  return (
    <>
      <div className="ficha-fila">
        <div className="campo">
          <label htmlFor={`${prefix}-descripcion`}>Descripción (opcional)</label>
          <input
            id={`${prefix}-descripcion`}
            name="description"
            maxLength={300}
            defaultValue={amenity?.description ?? ''}
            placeholder="Salón con parrilla para 40 personas"
          />
        </div>
      </div>
      <div className="ficha-fila">
        <div className="campo angosto">
          <label htmlFor={`${prefix}-abre`}>Abre</label>
          <HourInput id={`${prefix}-abre`} name="opensAt" required defaultValue={amenity?.opensAt ?? '08:00'} />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${prefix}-cierra`}>Cierra</label>
          <HourInput id={`${prefix}-cierra`} name="closesAt" required defaultValue={amenity?.closesAt ?? '23:00'} />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${prefix}-horas`}>Horas por reserva</label>
          <input
            id={`${prefix}-horas`}
            name="maxHours"
            type="number"
            min={1}
            max={24}
            required
            defaultValue={amenity?.maxHours ?? 4}
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${prefix}-dias`}>Días de anticipación</label>
          <input
            id={`${prefix}-dias`}
            name="advanceDays"
            type="number"
            min={1}
            max={90}
            required
            defaultValue={amenity?.advanceDays ?? 30}
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${prefix}-tope`}>Reservas por venir por UF</label>
          <input
            id={`${prefix}-tope`}
            name="maxUpcomingPerLot"
            type="number"
            min={1}
            max={10}
            required
            defaultValue={amenity?.maxUpcomingPerLot ?? 2}
          />
        </div>
      </div>
      <div className="campo angosto">
        <label htmlFor={`${prefix}-precio`}>Precio por reserva (opcional)</label>
        <input
          id={`${prefix}-precio`}
          name="price"
          inputMode="decimal"
          placeholder="Sin cargo"
          defaultValue={amenity?.price ? formatMoney(amenity.price).replace('$ ', '') : ''}
          aria-describedby={`${prefix}-precio-ayuda`}
        />
        <small id={`${prefix}-precio-ayuda`}>Se carga a las expensas de la UF cuando la reserva queda confirmada.</small>
      </div>
      <div className="campo angosto">
        <label htmlFor={`${prefix}-plazo`}>Cancelar sin cargo hasta (horas antes)</label>
        <input
          id={`${prefix}-plazo`}
          name="freeCancelHours"
          type="number"
          min={1}
          max={168}
          placeholder="Siempre"
          defaultValue={amenity?.freeCancelHours ?? ''}
          aria-describedby={`${prefix}-plazo-ayuda`}
        />
        <small id={`${prefix}-plazo-ayuda`}>
          Solo con precio. Si el vecino cancela más tarde, el cargo queda; si cancela la administración, se anula.
        </small>
      </div>
      <div className="campo angosto">
        <label htmlFor={`${prefix}-porcentaje`}>Se cobra al cancelar tarde (%)</label>
        <input
          id={`${prefix}-porcentaje`}
          name="lateCancelPercent"
          type="number"
          min={1}
          max={100}
          placeholder="100"
          defaultValue={amenity?.lateCancelPercent ?? ''}
          aria-describedby={`${prefix}-porcentaje-ayuda`}
        />
        <small id={`${prefix}-porcentaje-ayuda`}>
          Solo con plazo. Vacío cobra el precio entero; con un porcentaje, el resto vuelve a la cuenta de la UF.
        </small>
      </div>
      <label className="casilla">
        <input type="checkbox" name="requiresApproval" defaultChecked={amenity?.requiresApproval ?? false} /> Cada
        reserva la aprueba la administración
      </label>
    </>
  );
}

const settingsOf = (data: FormData) => ({
  description: text(data, 'description'),
  opensAt: text(data, 'opensAt'),
  closesAt: text(data, 'closesAt'),
  maxHours: number(data, 'maxHours'),
  advanceDays: number(data, 'advanceDays'),
  maxUpcomingPerLot: number(data, 'maxUpcomingPerLot'),
  requiresApproval: data.get('requiresApproval') === 'on',
  price: parseMoney(text(data, 'price')),
  freeCancelHours: text(data, 'freeCancelHours') ? number(data, 'freeCancelHours') : null,
  lateCancelPercent: text(data, 'lateCancelPercent') ? number(data, 'lateCancelPercent') : null,
});

export function AmenitiesView({
  communityId,
  amenities,
  bookings,
  waitlist,
}: {
  communityId: string;
  amenities: Amenity[];
  bookings: Booking[];
  waitlist: WaitlistEntry[];
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const now = new Date().toISOString();
  const upcoming = bookings.filter((b) => b.endsAt > now).reverse();
  const past = bookings.filter((b) => b.endsAt <= now);
  const pending = upcoming.filter((b) => b.state === 'pending');

  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void form.run(async () => {
      setNotice(null);
      const made = await api<Amenity>('POST', `${base}/amenities`, { name: text(data, 'name'), ...settingsOf(data) });
      setNotice(`${made.name} ya se puede reservar desde el portal.`);
      setFormKey((k) => k + 1);
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Espacios comunes</h1>
          <p>
            El SUM, las canchas o la parrilla, con su horario y sus límites. Los vecinos los reservan desde el portal y
            acá ves todas las reservas.
          </p>
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <NewItem label="Dar de alta un espacio" open={amenities.length === 0}>
        <form key={formKey} className="ficha" aria-labelledby={`${id}-alta`} onSubmit={create}>
          <h2 id={`${id}-alta`}>Dar de alta un espacio</h2>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-nombre`}>Nombre</label>
                <input id={`${id}-nombre`} name="name" maxLength={80} required placeholder="SUM, Cancha de tenis 1" />
              </div>
            </div>
            <SettingsFields prefix={`${id}-alta`} />
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Dando de alta…' : 'Dar de alta el espacio'}
              </button>
            </div>
          </div>
        </form>
      </NewItem>

      <section className="seccion" aria-labelledby={`${id}-espacios`}>
        <h2 id={`${id}-espacios`}>Espacios ({amenities.filter((a) => !a.retiredAt).length})</h2>
        {amenities.length === 0 ? (
          <div className="vacio">
            <strong>No hay espacios cargados</strong>
            Cuando des de alta uno, los vecinos lo pueden reservar desde el portal.
          </div>
        ) : (
          amenities.map((a) => <AmenityCard key={a.id} amenity={a} base={base} onNotice={setNotice} />)
        )}
      </section>

      {pending.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-pendientes`}>
          <h2 id={`${id}-pendientes`}>Para aprobar ({pending.length})</h2>
          {pending.map((b) => (
            <BookingRow key={b.id} booking={b} base={base} onNotice={setNotice} />
          ))}
        </section>
      )}

      {waitlist.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-espera`}>
          <h2 id={`${id}-espera`}>Lista de espera ({waitlist.length})</h2>
          <p className="apagado">Si una reserva se cancela o se rechaza, el horario pasa solo al primero que entra.</p>
          <ul className="adentro">
            {waitlist.map((w) => (
              <li key={w.id}>
                <div>
                  <strong>
                    {w.amenityName}, {formatDate(w.date)} de {w.from} a {w.until}
                  </strong>
                  <span className="apagado">
                    UF {w.lotCode}, {w.joinedByName}. Lugar {w.position}.
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="seccion" aria-labelledby={`${id}-reservas`}>
        <h2 id={`${id}-reservas`}>Reservas por venir ({upcoming.filter((b) => !b.cancelledAt).length})</h2>
        {upcoming.length === 0 ? (
          <p className="apagado">No hay reservas por venir.</p>
        ) : (
          upcoming
            .filter((b) => b.state !== 'pending')
            .map((b) => <BookingRow key={b.id} booking={b} base={base} onNotice={setNotice} />)
        )}
      </section>

      {past.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-pasadas`}>
          <h2 id={`${id}-pasadas`}>Últimos 30 días</h2>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Espacio</th>
                  <th>Día y horario</th>
                  <th>UF</th>
                  <th>Reservó</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {past.map((b) => (
                  <tr key={b.id}>
                    <td>{b.amenityName}</td>
                    <td>
                      {formatDate(b.date)} de {b.from} a {b.until}
                    </td>
                    <td>{b.lotCode}</td>
                    <td>{b.bookedByName}</td>
                    <td>
                      {b.state === 'rejected'
                        ? `Rechazada por ${b.reviewedByName}`
                        : b.cancelledAt
                          ? `Cancelada por ${b.cancelledByName}`
                          : 'Usada'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function AmenityCard({ amenity, base, onNotice }: { amenity: Amenity; base: string; onNotice: (t: string) => void }) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [editing, setEditing] = useState(false);
  const path = `${base}/amenities/${amenity.id}`;
  const run = (fn: () => Promise<unknown>, message: string) =>
    void action.run(async () => {
      await fn();
      onNotice(message);
      setEditing(false);
      router.refresh();
    });

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(() => api('POST', path, settingsOf(data)), `Guardaste el horario y los límites de ${amenity.name}.`);
  }

  return (
    <article className={`obra${amenity.retiredAt ? ' closed' : ''}`} aria-label={`Espacio ${amenity.name}`}>
      <div className="obra-cabeza">
        <div>
          <h3>{amenity.name}</h3>
          <p>
            {amenity.description && `${amenity.description}. `}De {amenity.opensAt} a {amenity.closesAt}, hasta{' '}
            {amenity.maxHours} {amenity.maxHours === 1 ? 'hora' : 'horas'} por reserva, con {amenity.advanceDays} días
            de anticipación y {amenity.maxUpcomingPerLot} por venir por UF.
            {amenity.requiresApproval && ' Cada reserva la aprueba la administración.'}
            {amenity.price !== null && ` Cada reserva cuesta ${formatMoney(amenity.price)}.`}
            {amenity.freeCancelHours !== null &&
              ` Se cancela sin cargo hasta ${amenity.freeCancelHours} ${amenity.freeCancelHours === 1 ? 'hora' : 'horas'} antes${
                amenity.lateCancelPercent !== null ? `; después se cobra el ${amenity.lateCancelPercent} %` : ''
              }.`}
          </p>
        </div>
        {amenity.retiredAt && <span className="etiqueta">Dado de baja</span>}
      </div>
      {editing && (
        <form className="ficha-campos" aria-label={`Cambiar ${amenity.name}`} onSubmit={save}>
          <SettingsFields prefix={id} amenity={amenity} />
          <div className="acciones">
            <button type="submit" className="boton chico" disabled={action.pending}>
              Guardar los cambios
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setEditing(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
      <ErrorNote message={action.error} />
      {!editing && (
        <div className="acciones">
          {amenity.retiredAt ? (
            <button
              type="button"
              className="boton chico secundario"
              disabled={action.pending}
              onClick={() =>
                run(() => api('POST', `${path}/reactivate`), `${amenity.name} se puede reservar de nuevo.`)
              }
            >
              Volver a poner en servicio
            </button>
          ) : (
            <>
              <button type="button" className="boton chico secundario" onClick={() => setEditing(true)}>
                Cambiar horario y límites
              </button>
              <button
                type="button"
                className="boton chico secundario"
                disabled={action.pending}
                onClick={() =>
                  run(() => api('POST', `${path}/retire`), `${amenity.name} quedó dado de baja: no se puede reservar.`)
                }
              >
                Dar de baja
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}

function BookingRow({ booking, base, onNotice }: { booking: Booking; base: string; onNotice: (t: string) => void }) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [asking, setAsking] = useState(false);
  const title = `${booking.amenityName}, ${formatDate(booking.date)} de ${booking.from} a ${booking.until}`;
  const pending = booking.state === 'pending';

  // Una pendiente se rechaza (queda la revisión); una confirmada se cancela. Las dos piden motivo.
  function cancel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = text(new FormData(event.currentTarget), 'reason');
    void action.run(async () => {
      await api('POST', `${base}/bookings/${booking.id}/${pending ? 'reject' : 'cancel'}`, { reason });
      onNotice(
        `${pending ? 'Rechazaste' : 'Cancelaste'} la reserva de ${title}. Avisale a ${booking.bookedByName}.`,
      );
      router.refresh();
    });
  }

  function approve() {
    void action.run(async () => {
      await api('POST', `${base}/bookings/${booking.id}/approve`);
      onNotice(`Aprobaste la reserva de ${title}. Avisale a ${booking.bookedByName}.`);
      router.refresh();
    });
  }

  return (
    <article className={`obra reserva${booking.cancelledAt ? ' closed' : ''}`} aria-label={`Reserva de ${title}`}>
      <div className="obra-cabeza">
        <div>
          <h3>{title}</h3>
          <p className="apagado">
            UF {booking.lotCode}, la hizo {booking.bookedByName}
            {booking.note && `. ${booking.note}`}
          </p>
          {booking.eventTitle && <p>Evento: {booking.eventTitle}</p>}
          {booking.cancelledAt && (
            <p className="apagado">
              Cancelada por {booking.cancelledByName}
              {booking.cancelReason && `: ${booking.cancelReason}`}
            </p>
          )}
        </div>
        {booking.cancelledAt && (
          <span className="etiqueta roja">{booking.state === 'rejected' ? 'Rechazada' : 'Cancelada'}</span>
        )}
        {pending && <span className="etiqueta dorada">Espera la aprobación</span>}
      </div>
      {!booking.cancelledAt &&
        (asking ? (
          <form className="ficha-fila obra-sumar" aria-label={`${pending ? "Rechazar" : "Cancelar"} la reserva de ${title}`} onSubmit={cancel}>
            <div className="campo">
              <label htmlFor={`${id}-motivo`}>Motivo, para avisarle al vecino</label>
              <input id={`${id}-motivo`} name="reason" maxLength={300} required />
            </div>
            <div className="campo angosto al-pie acciones">
              <button type="submit" className="boton chico peligro" disabled={action.pending}>
                {pending ? 'Rechazar la reserva' : 'Cancelar la reserva'}
              </button>
              <button type="button" className="boton chico secundario" onClick={() => setAsking(false)}>
                No, dejarla
              </button>
            </div>
          </form>
        ) : (
          <div className="acciones">
            {pending && (
              <button type="button" className="boton chico" disabled={action.pending} onClick={approve}>
                Aprobar
              </button>
            )}
            <button type="button" className="boton chico secundario" onClick={() => setAsking(true)}>
              {pending ? 'Rechazar' : 'Cancelar'}
            </button>
          </div>
        ))}
      <ErrorNote message={action.error} />
    </article>
  );
}
