'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';

/** El invitado completa lo que falta para recibir su código. */
export function GuestForm({ token, plate }: { token: string; plate: string | null }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const typedPlate = String(data.get('plate') ?? '').trim();
    void run(async () => {
      await panel('POST', `/api/invitacion/${token}`, {
        documentNumber: String(data.get('documentNumber') ?? ''),
        ...(typedPlate !== '' && typedPlate !== (plate ?? '') ? { plate: typedPlate } : {}),
      });
      router.refresh();
    });
  }

  return (
    <form className="pase-formulario" onSubmit={submit}>
      <h2>Completá tus datos para recibir el código</h2>
      <div className="campo">
        <label htmlFor="invitado-documento">Tu número de documento</label>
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
      <div className="campo">
        <label htmlFor="invitado-patente">Patente, si vas en auto</label>
        <input id="invitado-patente" name="plate" defaultValue={plate ?? ''} maxLength={12} autoCapitalize="characters" autoComplete="off" />
      </div>
      <ErrorNote message={error} />
      <button className="boton dorado grande" disabled={pending}>
        {pending ? 'Guardando…' : 'Recibir mi código'}
      </button>
    </form>
  );
}

/** Con el código ya entregado, lo único que el invitado puede cambiar es la patente. */
export function PlateForm({ token, plate }: { token: string; plate: string | null }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const [open, setOpen] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get('plate') ?? '');
    void run(async () => {
      await panel('POST', `/api/invitacion/${token}`, { plate: typed });
      setOpen(false);
      router.refresh();
    });
  }

  if (!open) {
    return (
      <p className="pase-patente">
        {plate ? (
          <>
            Vas en el auto <span className="patente">{plate}</span>
          </>
        ) : (
          'No cargaste una patente.'
        )}{' '}
        <button type="button" className="enlace-boton" onClick={() => setOpen(true)}>
          {plate ? 'Cambiar la patente' : 'Agregar la patente'}
        </button>
      </p>
    );
  }
  return (
    <form className="pase-formulario" onSubmit={submit}>
      <div className="campo">
        <label htmlFor="invitado-patente-nueva">Patente del auto en el que vas</label>
        <input
          id="invitado-patente-nueva"
          name="plate"
          defaultValue={plate ?? ''}
          required
          maxLength={12}
          autoCapitalize="characters"
          autoComplete="off"
          autoFocus
        />
      </div>
      <ErrorNote message={error} />
      <div className="acciones">
        <button className="boton" disabled={pending}>
          {pending ? 'Guardando…' : 'Guardar la patente'}
        </button>
        <button type="button" className="boton secundario" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
