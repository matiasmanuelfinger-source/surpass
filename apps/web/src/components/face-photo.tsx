'use client';

import { useRef, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatDayTime } from '@/lib/labels';
import type { Person } from '@/lib/types';

/** Lado mayor de la foto: alcanza para que un facial reconozca la cara. */
const MAX_SIDE = 640;
/** Tope que aceptan los terminales faciales (y la API). */
const MAX_BYTES = 200_000;

const dataUrlBytes = (dataUrl: string) => Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);

/** Achica la foto a 640 px y baja la calidad hasta que entre en lo que acepta un facial. */
async function toFaceJpeg(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrlBytes(dataUrl) <= MAX_BYTES) return dataUrl;
  }
  throw new Error('La foto pesa demasiado aun achicada.');
}

/**
 * Foto de una persona para los terminales faciales: de frente, con la cara descubierta. Se ve la
 * de hoy y en cuántos faciales ya está cargada. Cambiarla reemplaza la anterior; quitarla la borra.
 */
export function FacePhoto({
  communityId,
  person,
  canWrite,
}: {
  communityId: string;
  person: Person;
  canWrite: boolean;
}) {
  const path = `/communities/${communityId}/persons/${person.id}`;
  const [photo, setPhoto] = useState(person.photo ?? null);
  const [terminals, setTerminals] = useState(person.faceTerminals ?? { loaded: 0, total: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const save = useSubmit();

  async function refresh() {
    const fresh = await api<Person>('GET', path);
    setPhoto(fresh.photo ?? null);
    setTerminals(fresh.faceTerminals ?? { loaded: 0, total: 0 });
  }

  async function pick(file: File | undefined) {
    setPickError(null);
    setNotice(null);
    if (input.current) input.current.value = '';
    if (!file) return;
    let dataUrl: string;
    try {
      dataUrl = await toFaceJpeg(file);
    } catch {
      setPickError('Ese archivo no es una foto que se pueda usar. Probá con otra.');
      return;
    }
    void save.run(async () => {
      await api('POST', `${path}/photo`, { photo: dataUrl });
      await refresh();
      setNotice('Foto guardada. Los faciales la cargan en la próxima pasada del agente.');
    });
  }

  function remove() {
    setNotice(null);
    void save.run(async () => {
      await api('DELETE', `${path}/photo`);
      await refresh();
      setNotice('Foto quitada. Los faciales la borran en la próxima pasada del agente.');
    });
  }

  return (
    <section className="pila" aria-label={`Foto para los faciales de ${person.fullName}`} style={{ gap: '0.5rem' }}>
      <h3>Foto para los faciales</h3>
      {photo ? (
        <div className="foto-fila">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/backend${path}/photo?v=${photo.id}`}
            alt={`Foto de ${person.fullName}`}
            className="foto-vista"
          />
          <div className="pila" style={{ gap: '0.25rem' }}>
            <span>
              {terminals.total === 0
                ? 'Todavía no hay faciales en el barrio.'
                : `Cargada en ${terminals.loaded} de ${terminals.total} ${terminals.total === 1 ? 'facial' : 'faciales'}.`}
            </span>
            <span className="apagado">
              La cargó {photo.uploadedBy} el {formatDayTime(photo.uploadedAt)}.
            </span>
          </div>
        </div>
      ) : (
        <p className="apagado">
          {person.documentNumber
            ? 'Sin foto: los faciales no la reconocen.'
            : 'Sin foto. Para los faciales hace falta también el documento: el facial reconoce por DNI.'}
        </p>
      )}
      {canWrite && (
        <div className="acciones">
          <button
            type="button"
            className="boton chico secundario"
            disabled={save.pending}
            onClick={() => input.current?.click()}
          >
            {photo ? 'Cambiar la foto' : 'Cargar la foto'}
          </button>
          {photo && (
            <ConfirmButton
              label="Quitar la foto"
              confirmLabel="Sí, borrar la foto"
              disabled={save.pending}
              onConfirm={remove}
            />
          )}
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="user"
        className="solo-lectores"
        aria-label={`Archivo de la foto de ${person.fullName}`}
        tabIndex={-1}
        onChange={(event) => void pick(event.target.files?.[0])}
      />
      {pickError && (
        <p className="aviso error" role="alert">
          {pickError}
        </p>
      )}
      <ErrorNote message={save.error} />
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
