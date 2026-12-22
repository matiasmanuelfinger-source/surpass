'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { PhotoPicker } from '@/components/attached-photos';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { Infraction } from '@/lib/types';
import { InfractionCard } from './infraction-card';

/** Portal del vecino: las actas de su UF y, mientras no estén resueltas, su descargo. */
export function ResidentInfractionsView({ communityId, mine }: { communityId: string; mine: Infraction[] }) {
  // El aviso vive acá y no en el formulario: al actualizarse la página el acta ya no está pendiente
  // y el formulario desaparece, pero el aviso tiene que quedar a la vista.
  const [sentId, setSentId] = useState<string | null>(null);
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Infracciones</h1>
          <p>Las actas al reglamento de tu UF. Mientras no estén resueltas, podés mandar tu descargo una vez.</p>
        </div>
      </div>
      {mine.length === 0 ? (
        <div className="vacio">
          <strong>Tu UF no tiene actas</strong>
          Si la guardia labra una, la vas a ver acá.
        </div>
      ) : (
        <div className="pila">
          {mine.map((infraction) => (
            <InfractionCard key={infraction.id} communityId={communityId} infraction={infraction}>
              {sentId === infraction.id ? (
                <p className="aviso exito" role="status">
                  Mandaste tu descargo. La administración lo va a leer antes de resolver.
                </p>
              ) : (
                infraction.status === 'pending' && (
                  <AppealForm communityId={communityId} infraction={infraction} onSent={() => setSentId(infraction.id)} />
                )
              )}
            </InfractionCard>
          ))}
        </div>
      )}
    </>
  );
}

function AppealForm({
  communityId,
  infraction,
  onSent,
}: {
  communityId: string;
  infraction: Infraction;
  onSent: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [photos, setPhotos] = useState<string[]>([]);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const textValue = String(new FormData(event.currentTarget).get('text') ?? '').trim();
    void form.run(async () => {
      await api('POST', `/communities/${communityId}/infractions/${infraction.id}/appeal`, {
        text: textValue,
        photos,
      });
      onSent();
      router.refresh();
    });
  }

  return (
    <form className="acta-parte" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h3 id={`${id}-titulo`}>Mandar mi descargo</h3>
      <div className="campo">
        <label htmlFor={`${id}-texto`}>Tu descargo</label>
        <textarea id={`${id}-texto`} name="text" required maxLength={2000} rows={3} />
      </div>
      <PhotoPicker photos={photos} onChange={setPhotos} noun="del descargo" />
      <ErrorNote message={form.error} />
      <div className="acciones">
        <button type="submit" className="boton" disabled={form.pending}>
          Mandar el descargo
        </button>
      </div>
    </form>
  );
}
