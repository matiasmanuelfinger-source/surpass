'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { prepareFacePhoto } from '@/lib/face-photo-prep';
import { formatDayTime } from '@/lib/labels';
import type { OwnFacePhoto as OwnFacePhotoState, Person } from '@/lib/types';

/** Cómo sacar una foto que el facial lea bien. */
export function FacePhotoTips() {
  return (
    <ul className="apagado" style={{ margin: 0, paddingLeft: '1.25rem' }}>
      <li>De frente, mirando a la cámara, con la cara entera a la vista.</li>
      <li>Sin gorra, capucha ni anteojos de sol.</li>
      <li>Con buena luz de frente, sin sombras ni reflejos.</li>
      <li>Solo vos en la foto, sobre un fondo liso.</li>
    </ul>
  );
}

/**
 * Elegir o sacar la foto y revisarla antes de mandarla. Si tiene algo que impide que el facial la
 * lea, se dice qué y se pide otra; la administración puede guardarla igual, el vecino no.
 */
function FacePhotoPicker({
  who,
  label,
  disabled,
  allowOverride,
  consentLabel,
  onReady,
}: {
  who: string;
  label: string;
  disabled: boolean;
  allowOverride: boolean;
  /** Lo que se acepta antes de elegir la foto: es un dato biométrico (Ley 25.326). */
  consentLabel: React.ReactNode;
  onReady: (dataUrl: string) => void;
}) {
  const [consent, setConsent] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [rejected, setRejected] = useState<{ dataUrl: string; problems: string[] } | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    setPickError(null);
    setRejected(null);
    if (input.current) input.current.value = '';
    if (!file) return;
    if (!consent) {
      setPickError('Primero marcá la casilla del consentimiento: sin eso la foto no se guarda.');
      return;
    }
    setChecking(true);
    try {
      const prepared = await prepareFacePhoto(file);
      if (prepared.problems.length > 0) setRejected(prepared);
      else onReady(prepared.dataUrl);
    } catch {
      setPickError('Ese archivo no es una foto que se pueda usar. Probá con otra.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <label className="casilla">
        <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        <span>{consentLabel}</span>
      </label>
      <div className="acciones">
        <button
          type="button"
          className="boton chico secundario"
          disabled={disabled || checking || !consent}
          onClick={() => input.current?.click()}
        >
          {checking ? 'Revisando la foto…' : label}
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="user"
        className="solo-lectores"
        aria-label={`Archivo de la foto de ${who}`}
        tabIndex={-1}
        onChange={(event) => void pick(event.target.files?.[0])}
      />
      {pickError && (
        <p className="aviso error" role="alert">
          {pickError}
        </p>
      )}
      {rejected && (
        <div className="aviso error" role="alert">
          <strong>Esta foto no sirve para el facial:</strong>
          <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.25rem' }}>
            {rejected.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
          {allowOverride && (
            <button
              type="button"
              className="boton chico secundario"
              style={{ marginTop: '0.5rem' }}
              disabled={disabled}
              onClick={() => {
                const dataUrl = rejected.dataUrl;
                setRejected(null);
                onReady(dataUrl);
              }}
            >
              Guardarla igual
            </button>
          )}
        </div>
      )}
    </>
  );
}

function terminalsText(t: { loaded: number; total: number }): string {
  if (t.total === 0) return 'Todavía no hay faciales en el barrio.';
  return `Cargada en ${t.loaded} de ${t.total} ${t.total === 1 ? 'facial' : 'faciales'}.`;
}

/**
 * Foto de una persona del padrón para los terminales faciales, como la ve la administración. Se
 * ve la de hoy y en cuántos faciales ya está cargada. Cambiarla reemplaza la anterior; quitarla la
 * borra.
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
  const save = useSubmit();

  async function refresh() {
    const fresh = await api<Person>('GET', path);
    setPhoto(fresh.photo ?? null);
    setTerminals(fresh.faceTerminals ?? { loaded: 0, total: 0 });
  }

  function upload(dataUrl: string) {
    setNotice(null);
    void save.run(async () => {
      await api('POST', `${path}/photo`, { photo: dataUrl, consent: true });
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
          <img src={`/api/backend${path}/photo?v=${photo.id}`} alt={`Foto de ${person.fullName}`} className="foto-vista" />
          <div className="pila" style={{ gap: '0.25rem' }}>
            <span>{terminalsText(terminals)}</span>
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
        <>
          <FacePhotoTips />
          <FacePhotoPicker
            who={person.fullName}
            label={photo ? 'Cambiar la foto' : 'Cargar la foto'}
            disabled={save.pending}
            allowOverride
            consentLabel={`${person.fullName} firmó su consentimiento para que el barrio use su foto en los faciales.`}
            onReady={upload}
          />
          {photo && (
            <div className="acciones">
              <ConfirmButton
                label="Quitar la foto"
                confirmLabel="Sí, borrar la foto"
                disabled={save.pending}
                onConfirm={remove}
              />
            </div>
          )}
        </>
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

/**
 * La foto propia del vecino, en el portal. La carga él mismo la primera vez, con la revisión de
 * foto apta; para cambiarla se la pide a la administración.
 */
export function OwnFacePhoto({ communityId, initial }: { communityId: string; initial: OwnFacePhotoState }) {
  const path = `/communities/${communityId}/faces/mine`;
  const [state, setState] = useState(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const save = useSubmit();

  function upload(dataUrl: string) {
    setNotice(null);
    void save.run(async () => {
      await api('POST', path, { photo: dataUrl, consent: true });
      setState(await api<OwnFacePhotoState>('GET', path));
      setNotice('¡Listo! Tu foto quedó guardada. En un rato los faciales del barrio te van a reconocer.');
    });
  }

  function remove() {
    setNotice(null);
    void save.run(async () => {
      await api('DELETE', path);
      setState(await api<OwnFacePhotoState>('GET', path));
      setNotice('Tu foto quedó borrada. Los faciales la quitan en la próxima pasada; mientras, entrás por la guardia.');
    });
  }

  return (
    <section className="ficha pila" aria-label="Mi foto para el facial" style={{ gap: '0.75rem' }}>
      {state.photo ? (
        <>
        <div className="foto-fila">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/backend${path}/photo?v=${state.photo.id}`} alt="Mi foto para el facial" className="foto-vista" />
          <div className="pila" style={{ gap: '0.25rem' }}>
            <span>{terminalsText(state.faceTerminals)}</span>
            <span className="apagado">Cargada el {formatDayTime(state.photo.uploadedAt)}.</span>
            <span className="apagado">Para cambiarla, pedíselo a la administración.</span>
          </div>
        </div>
        <div className="acciones">
          <ConfirmButton
            label="Borrar mi foto"
            confirmLabel="Sí, borrar mi foto"
            disabled={save.pending}
            onConfirm={remove}
          />
        </div>
        </>
      ) : (
        <>
          <p>
            Cargá una foto tuya para entrar con el facial, sin esperar en la guardia. La revisamos antes de
            guardarla para que el facial te reconozca bien.
          </p>
          {!state.hasDocument && (
            <p className="aviso nota">
              En el padrón no figura tu documento: pedile a la administración que lo cargue, porque el facial
              reconoce por DNI.
            </p>
          )}
          <FacePhotoTips />
          <FacePhotoPicker
            who="vos"
            label="Sacar o elegir mi foto"
            disabled={save.pending}
            allowOverride={false}
            consentLabel={
              <>
                Acepto que el barrio use esta foto solo para reconocerme en los faciales del acceso. Puedo
                borrarla cuando quiera desde acá. <Link href="/privacidad">Política de privacidad</Link>
              </>
            }
            onReady={upload}
          />
        </>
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
