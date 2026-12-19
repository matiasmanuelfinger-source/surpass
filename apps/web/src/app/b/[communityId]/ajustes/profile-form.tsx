'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { COMMUNITY_KIND_LABEL } from '@/lib/labels';
import type { CommunityProfile } from '@/lib/types';

export function ProfileForm({ communityId, profile }: { communityId: string; profile: CommunityProfile }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    void form.run(async () => {
      setNotice(null);
      await api('PUT', `/communities/${communityId}/profile`, {
        name: text('name'),
        kind: text('kind'),
        address: text('address') || null,
        guardPhone: text('guardPhone') || null,
      });
      setNotice('Datos guardados. El invitado ve la dirección y el teléfono de la guardia en su invitación.');
      router.refresh();
    });
  }

  return (
    <form className="ficha" aria-labelledby={`${id}-datos`} onSubmit={save}>
      <h2 id={`${id}-datos`}>Datos del barrio</h2>
      <div className="ficha-campos">
        <div className="ficha-fila">
          <div className="campo">
            <label htmlFor={`${id}-nombre`}>Nombre del barrio</label>
            <input id={`${id}-nombre`} name="name" maxLength={120} required defaultValue={profile.name} />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-tipo`}>Tipo</label>
            <select id={`${id}-tipo`} name="kind" defaultValue={profile.kind}>
              {(Object.keys(COMMUNITY_KIND_LABEL) as CommunityProfile['kind'][]).map((k) => (
                <option key={k} value={k}>
                  {COMMUNITY_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="ficha-fila">
          <div className="campo">
            <label htmlFor={`${id}-direccion`}>Dirección (opcional)</label>
            <input
              id={`${id}-direccion`}
              name="address"
              maxLength={200}
              defaultValue={profile.address ?? ''}
              placeholder="Ruta 8 km 52, Pilar"
            />
            <small>El invitado la ve en su invitación, con un enlace al mapa.</small>
          </div>
          <div className="campo">
            <label htmlFor={`${id}-telefono`}>Teléfono de la guardia (opcional)</label>
            <input
              id={`${id}-telefono`}
              name="guardPhone"
              type="tel"
              maxLength={30}
              defaultValue={profile.guardPhone ?? ''}
              placeholder="+54 11 4444-5555"
            />
            <small>El invitado lo ve para llamar si algo falla al llegar.</small>
          </div>
        </div>
        <ErrorNote message={form.error} />
        {notice && (
          <p className="aviso exito" role="status">
            {notice}
          </p>
        )}
        <div className="acciones">
          <button type="submit" className="boton grande" disabled={form.pending}>
            {form.pending ? 'Guardando…' : 'Guardar los datos'}
          </button>
        </div>
      </div>
    </form>
  );
}
