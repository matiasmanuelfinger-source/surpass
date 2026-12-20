'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { MAX_BYTES, dataUrlBytes, photoToJpeg, readAsDataUrl, sizeText } from '@/components/insurance-documents';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { PAPER_LABEL, RATING_LABEL, RATING_TAG, formatDate, formatDayTime } from '@/lib/labels';
import type { PaperKind, PersonDocument, PersonNote, Rating } from '@/lib/types';

const PAPER_WITH_ARTICLE: Record<PaperKind, string> = {
  background_check: 'el certificado de antecedentes',
  driver_license: 'la licencia de conducir',
  monotributo: 'el monotributo',
};

/**
 * Papeles que pide el barrio a un tercero (certificado de antecedentes, licencia de conducir,
 * monotributo): todos los cargados, vencidos y vigentes, con su archivo para abrir. Quien corrige
 * el padrón ve además el formulario para cargar uno, en PDF o foto.
 */
export function PersonPapers({
  communityId,
  personId,
  who,
  canUpload,
}: {
  communityId: string;
  personId: string;
  who: string;
  canUpload: boolean;
}) {
  const id = useId();
  const base = `/communities/${communityId}`;
  const path = `${base}/persons/${personId}/documents`;
  const [docs, setDocs] = useState<PersonDocument[] | null>(null);
  const [kind, setKind] = useState<PaperKind>('background_check');
  const [file, setFile] = useState<{ dataUrl: string; name: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = useSubmit();
  const save = useSubmit();

  useEffect(() => {
    void load.run(async () => setDocs(await api<PersonDocument[]>('GET', path)));
    // Se lee una vez al abrir; después de cargar uno se vuelve a leer a mano.
  }, [path]);

  async function pick(picked: File | undefined) {
    setFileError(null);
    setNotice(null);
    setFile(null);
    if (!picked) return;
    try {
      const dataUrl = picked.type === 'application/pdf' ? await readAsDataUrl(picked) : await photoToJpeg(picked);
      if (dataUrlBytes(dataUrl) > MAX_BYTES) {
        setFileError('El archivo pesa más de 2 MB. Escanealo con menos calidad o sacale una foto.');
      } else {
        setFile({
          dataUrl,
          name: picked.type === 'application/pdf' ? picked.name : picked.name.replace(/\.[^.]+$/, '') + '.jpg',
        });
      }
    } catch {
      setFileError('Ese archivo no se puede usar. Subí un PDF o una foto.');
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setFileError('Elegí el PDF o sacale una foto al papel.');
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const date = String(data.get('date') ?? '');
    void save.run(async () => {
      const saved = await api<PersonDocument>('POST', path, {
        kind,
        file: file.dataUrl,
        fileName: file.name,
        ...(kind === 'background_check' ? { issuedOn: date } : { validUntil: date }),
      });
      setDocs(await api<PersonDocument[]>('GET', path));
      setFile(null);
      form.reset();
      if (input.current) input.current.value = '';
      setNotice(
        `Se guardó ${PAPER_WITH_ARTICLE[saved.kind]}: ${
          saved.issuedOn ? `emitido el ${formatDate(saved.issuedOn)}` : `vence el ${formatDate(saved.validUntil)}`
        }.`,
      );
    });
  }

  return (
    <section className="seguros" aria-label={`Papeles de ${who}`}>
      <h3>Antecedentes, licencia y monotributo de {who}</h3>
      <ErrorNote message={load.error} />
      {docs === null ? (
        !load.error && <p className="apagado">Cargando…</p>
      ) : docs.length === 0 ? (
        <p className="apagado">Todavía no tiene ningún papel cargado.</p>
      ) : (
        <ul className="lista-seguros">
          {docs.map((doc) => (
            <li key={doc.id}>
              <div>
                <strong>{PAPER_LABEL[doc.kind]}</strong>{' '}
                {doc.issuedOn ? (
                  <span className="etiqueta">Emitido el {formatDate(doc.issuedOn)}</span>
                ) : (
                  <span className={`etiqueta ${doc.state === 'valid' ? 'verde' : 'roja'}`}>
                    {doc.state === 'valid' ? 'Vence' : 'Venció'} el {formatDate(doc.validUntil)}
                  </span>
                )}
                <span className="apagado bloque">
                  Lo cargó {doc.uploadedBy} el {formatDayTime(doc.uploadedAt)}
                </span>
              </div>
              <a
                className="boton chico secundario"
                href={`/api/backend${base}/person-documents/${doc.id}/file`}
                target="_blank"
                rel="noopener"
              >
                Ver {doc.contentType === 'application/pdf' ? 'PDF' : 'foto'} ({sizeText(doc.size)})
              </a>
            </li>
          ))}
        </ul>
      )}

      {canUpload && (
        <form className="formulario" onSubmit={submit} aria-label={`Cargar un papel de ${who}`}>
          <label className="campo">
            <span>Qué papel es</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as PaperKind)} name="kind">
              {(Object.keys(PAPER_LABEL) as PaperKind[]).map((k) => (
                <option key={k} value={k}>
                  {PAPER_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="campo angosto">
            <span>{kind === 'background_check' ? 'Emitido el' : 'Vence el'}</span>
            <input name="date" type="date" required />
          </label>
          <label className="campo fila-entera">
            <span>PDF o foto</span>
            <input
              ref={input}
              type="file"
              accept="application/pdf,image/*"
              aria-describedby={`${id}-archivo`}
              onChange={(e) => void pick(e.target.files?.[0])}
            />
            <small id={`${id}-archivo`}>
              {file
                ? `Listo: ${file.name} (${sizeText(dataUrlBytes(file.dataUrl))}).`
                : 'Desde el teléfono podés sacarle una foto. Hasta 2 MB. Se guardan todos los que cargues.'}
            </small>
          </label>
          <div className="acciones fila-entera">
            <button className="boton" disabled={save.pending}>
              {save.pending ? 'Guardando…' : 'Guardar papel'}
            </button>
          </div>
          {fileError && (
            <p className="aviso error fila-entera" role="alert">
              {fileError}
            </p>
          )}
          <ErrorNote message={save.error} />
          {notice && (
            <p className="aviso exito fila-entera" role="status">
              {notice}
            </p>
          )}
        </form>
      )}
    </section>
  );
}

/**
 * Notas de comportamiento de una persona, de la más nueva a la más vieja, con el formulario para
 * sumar una. La escriben la administración y la guardia; no se editan ni se borran.
 */
export function BehaviorNotes({
  communityId,
  personId,
  who,
  onSaved,
}: {
  communityId: string;
  personId: string;
  who: string;
  onSaved?: (note: PersonNote) => void;
}) {
  const path = `/communities/${communityId}/persons/${personId}/notes`;
  const [notes, setNotes] = useState<PersonNote[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useSubmit();
  const save = useSubmit();

  useEffect(() => {
    void load.run(async () => setNotes(await api<PersonNote[]>('GET', path)));
  }, [path]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const note = String(data.get('note') ?? '');
    const rating = data.get('rating') as Rating | null;
    setNotice(null);
    void save.run(async () => {
      if (!rating) throw new Error('Elegí cómo se portó: bien, regular o mal.');
      const saved = await api<PersonNote>('POST', path, { rating, note });
      setNotes((list) => [saved, ...(list ?? [])]);
      form.reset();
      setNotice('Nota guardada.');
      onSaved?.(saved);
    });
  }

  return (
    <section className="notas-comportamiento" aria-label={`Comportamiento de ${who}`}>
      <h3>Comportamiento de {who}</h3>
      <form className="formulario" onSubmit={submit} aria-label={`Anotar el comportamiento de ${who}`}>
        <fieldset className="opciones fichas fila-entera">
          <legend>Cómo se portó</legend>
          {(Object.keys(RATING_LABEL) as Rating[]).map((r) => (
            <label key={r} className={`semaforo ${RATING_TAG[r]}`}>
              <input type="radio" name="rating" value={r} required />
              {RATING_LABEL[r]}
            </label>
          ))}
        </fieldset>
        <label className="campo fila-entera">
          <span>Qué pasó</span>
          <textarea name="note" required maxLength={500} rows={2} />
        </label>
        <div className="acciones fila-entera">
          <button className="boton" disabled={save.pending}>
            {save.pending ? 'Guardando…' : 'Guardar nota'}
          </button>
        </div>
        <ErrorNote message={save.error} />
        {notice && (
          <p className="aviso exito fila-entera" role="status">
            {notice}
          </p>
        )}
      </form>
      <ErrorNote message={load.error} />
      {notes === null ? (
        !load.error && <p className="apagado">Cargando…</p>
      ) : notes.length === 0 ? (
        <p className="apagado">Todavía no tiene notas.</p>
      ) : (
        <ul className="lista-notas">
          {notes.map((n) => (
            <li key={n.id}>
              <span className={`etiqueta ${RATING_TAG[n.rating]}`}>{RATING_LABEL[n.rating]}</span> {n.note}
              <span className="apagado bloque">
                {n.authorName}, {formatDayTime(n.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
