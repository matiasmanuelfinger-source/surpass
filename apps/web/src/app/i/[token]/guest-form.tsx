'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';
import type { GuestArrival, PublicInvitation } from '@/lib/types';

/** Hoy en Argentina, como AAAA-MM-DD: nadie nació mañana. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

/** A pie o en vehículo; en vehículo, la patente y cómo es, que la guardia anota en la entrada. */
function ArrivalFields({ invitation }: { invitation: PublicInvitation }) {
  const [arrival, setArrival] = useState<GuestArrival | null>(invitation.arrival ?? (invitation.plate ? 'vehicle' : null));
  return (
    <>
      <fieldset className="opciones fichas">
        <legend>¿Cómo llegás?</legend>
        <label>
          <input type="radio" name="arrival" value="foot" required checked={arrival === 'foot'} onChange={() => setArrival('foot')} />A
          pie
        </label>
        <label>
          <input type="radio" name="arrival" value="vehicle" checked={arrival === 'vehicle'} onChange={() => setArrival('vehicle')} />
          En vehículo
        </label>
      </fieldset>
      {arrival === 'vehicle' && (
        <>
          <div className="campo">
            <label htmlFor="invitado-patente">Patente</label>
            <input
              id="invitado-patente"
              name="plate"
              defaultValue={invitation.plate ?? ''}
              required
              maxLength={12}
              autoCapitalize="characters"
              autoComplete="off"
            />
          </div>
          <div className="campo">
            <label htmlFor="invitado-vehiculo">Marca, modelo y color</label>
            <input
              id="invitado-vehiculo"
              name="vehicle"
              defaultValue={invitation.vehicle ?? ''}
              required
              maxLength={80}
              placeholder="Fiat Cronos gris"
              autoComplete="off"
            />
          </div>
        </>
      )}
    </>
  );
}

/** Cómo llega, tal como lo pide la API: a pie no lleva patente ni vehículo. */
function arrivalOf(data: FormData) {
  const arrival = String(data.get('arrival') ?? '');
  return arrival === 'vehicle'
    ? { arrival, plate: String(data.get('plate') ?? ''), vehicle: String(data.get('vehicle') ?? '') }
    : { arrival };
}

/**
 * El invitado completa todo lo que la guardia le pediría en la entrada. Con todo cargado recibe
 * el código, y en la guardia ya no tiene que dictar nada.
 */
export function GuestForm({ token, invitation }: { token: string; invitation: PublicInvitation }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      await panel('POST', `/api/invitacion/${token}`, {
        fullName: String(data.get('fullName') ?? ''),
        ...(invitation.hasDocument ? {} : { documentNumber: String(data.get('documentNumber') ?? '') }),
        birthDate: String(data.get('birthDate') ?? ''),
        phone: String(data.get('phone') ?? ''),
        ...arrivalOf(data),
      });
      router.refresh();
    });
  }

  return (
    <form className="pase-formulario" onSubmit={submit}>
      <h2>Completá tus datos para recibir el código</h2>
      <p className="apagado">Son los que te pediría la guardia. Con esto cargado, en la entrada solo mostrás el código y tu documento.</p>
      <div className="campo">
        <label htmlFor="invitado-nombre">Nombre y apellido</label>
        <input
          id="invitado-nombre"
          name="fullName"
          defaultValue={invitation.guestName}
          required
          maxLength={120}
          autoComplete="name"
          aria-describedby="invitado-nombre-ayuda"
        />
        <small id="invitado-nombre-ayuda">Como figura en tu documento.</small>
      </div>
      {!invitation.hasDocument && (
        <div className="campo">
          <label htmlFor="invitado-documento">Número de documento</label>
          <input
            id="invitado-documento"
            name="documentNumber"
            inputMode="numeric"
            autoComplete="off"
            required
            minLength={5}
            maxLength={20}
            aria-describedby="invitado-documento-ayuda"
          />
          <small id="invitado-documento-ayuda">La guardia lo compara con tu documento cuando llegás.</small>
        </div>
      )}
      <div className="campo">
        <label htmlFor="invitado-nacimiento">Fecha de nacimiento</label>
        <input id="invitado-nacimiento" name="birthDate" type="date" required min="1900-01-01" max={today()} autoComplete="bday" />
      </div>
      <div className="campo">
        <label htmlFor="invitado-telefono">Teléfono</label>
        <input
          id="invitado-telefono"
          name="phone"
          type="tel"
          inputMode="tel"
          required
          maxLength={30}
          autoComplete="tel"
          placeholder="11 5555-1234"
        />
      </div>
      <ArrivalFields invitation={invitation} />
      <ErrorNote message={error} />
      <button className="boton dorado grande" disabled={pending}>
        {pending ? 'Guardando…' : 'Recibir mi código'}
      </button>
    </form>
  );
}

/** Con el código ya entregado, lo único que el invitado puede cambiar es cómo llega. */
export function ArrivalForm({ token, invitation }: { token: string; invitation: PublicInvitation }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const [open, setOpen] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      await panel('POST', `/api/invitacion/${token}`, arrivalOf(data));
      setOpen(false);
      router.refresh();
    });
  }

  if (!open) {
    return (
      <p className="pase-patente">
        {invitation.arrival === 'vehicle' ? (
          <>
            Llegás en {invitation.vehicle}, patente <span className="patente">{invitation.plate}</span>.
          </>
        ) : (
          'Llegás a pie.'
        )}{' '}
        <button type="button" className="enlace-boton" onClick={() => setOpen(true)}>
          Cambiar cómo llegás
        </button>
      </p>
    );
  }
  return (
    <form className="pase-formulario" onSubmit={submit}>
      <ArrivalFields invitation={invitation} />
      <ErrorNote message={error} />
      <div className="acciones">
        <button className="boton" disabled={pending}>
          {pending ? 'Guardando…' : 'Guardar cómo llego'}
        </button>
        <button type="button" className="boton secundario" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
