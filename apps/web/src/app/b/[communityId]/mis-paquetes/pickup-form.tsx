'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { Parcel } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

/**
 * El vecino dice quién va a retirar su paquete. La guardia lo ve al entregarlo; una autorización
 * nueva reemplaza a la anterior.
 */
export function PickupForm({ communityId, parcel }: { communityId: string; parcel: Parcel }) {
  const id = useId();
  const router = useRouter();
  const submit = useSubmit();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void submit.run(async () => {
      const done = await api<Parcel>('POST', `/communities/${communityId}/parcels/${parcel.id}/pickup-authorizations`, {
        name: text(data, 'name'),
        document: text(data, 'document'),
      });
      setNotice(`Listo: la guardia le va a entregar el paquete a ${done.pickupBy?.name}.`);
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      {!open ? (
        <div className="acciones">
          <button type="button" className="boton chico secundario" onClick={() => setOpen(true)}>
            {parcel.pickupBy ? 'Autorizar a otra persona' : 'Autorizar a alguien a retirarlo'}
          </button>
        </div>
      ) : (
        <form
          className="ficha-fila obra-sumar"
          aria-label={`Autorizar a retirar el paquete para ${parcel.recipientName}`}
          onSubmit={send}
        >
          <div className="campo">
            <label htmlFor={`${id}-nombre`}>Nombre y apellido de quien lo retira</label>
            <input id={`${id}-nombre`} name="name" maxLength={120} required autoFocus />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-documento`}>Documento (opcional)</label>
            <input id={`${id}-documento`} name="document" maxLength={20} inputMode="numeric" />
          </div>
          <div className="campo angosto al-pie acciones">
            <button type="submit" className="boton chico" disabled={submit.pending}>
              {submit.pending ? 'Guardando…' : 'Autorizar'}
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setOpen(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
      <ErrorNote message={submit.error} />
    </>
  );
}
