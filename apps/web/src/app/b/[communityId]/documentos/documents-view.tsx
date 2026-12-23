'use client';

import { useId, useRef, useState } from 'react';
import { dataUrlBytes, MAX_BYTES, photoToJpeg, readAsDataUrl, sizeText } from '@/components/insurance-documents';
import { ErrorNote, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { DOCUMENT_AUDIENCE_LABEL, DOCUMENT_CATEGORY_LABEL, formatDayTime } from '@/lib/labels';
import type { CommunityDocument } from '@/lib/types';

/** Retirar un documento: pide el motivo antes. */
function Withdraw({ doc, onDone }: { doc: CommunityDocument; onDone: (reason: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const action = useSubmit();
  if (!open) {
    return (
      <button type="button" className="boton chico secundario" onClick={() => setOpen(true)}>
        Retirar
      </button>
    );
  }
  return (
    <form
      className="pila"
      aria-label={`Retirar ${doc.title}`}
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(() => onDone(reason));
      }}
    >
      <label className="campo">
        <span>Por qué se retira</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
      </label>
      <div className="acciones">
        <button className="boton chico peligro" disabled={action.pending}>
          Retirar el documento
        </button>
        <button type="button" className="boton chico secundario" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      <ErrorNote message={action.error} />
    </form>
  );
}

export function DocumentsView({
  communityId,
  canManage,
  initial,
}: {
  communityId: string;
  canManage: boolean;
  initial: CommunityDocument[];
}) {
  const id = useId();
  const base = `/communities/${communityId}/documents`;
  const [docs, setDocs] = useState(initial);
  const [file, setFile] = useState<{ dataUrl: string; name: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const save = useSubmit();
  const reload = async () => setDocs(await api<CommunityDocument[]>('GET', base));

  async function pick(picked: File | undefined) {
    setFileError(null);
    setNotice(null);
    setFile(null);
    if (!picked) return;
    try {
      const pdf = picked.type === 'application/pdf';
      const dataUrl = pdf ? await readAsDataUrl(picked) : await photoToJpeg(picked);
      if (dataUrlBytes(dataUrl) > MAX_BYTES) {
        setFileError('El archivo pesa más de 2 MB. Guardalo con menos calidad o partilo en dos.');
      } else {
        setFile({ dataUrl, name: pdf ? picked.name : picked.name.replace(/\.[^.]+$/, '') + '.jpg' });
      }
    } catch {
      setFileError('Ese archivo no se puede usar. Subí un PDF o una foto.');
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setFileError('Elegí el PDF o la foto del documento.');
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    void save.run(async () => {
      const saved = await api<CommunityDocument>('POST', base, {
        title: String(data.get('title') ?? ''),
        category: String(data.get('category') ?? ''),
        audience: String(data.get('audience') ?? ''),
        description: String(data.get('description') ?? ''),
        file: file.dataUrl,
        fileName: file.name,
      });
      await reload();
      setFile(null);
      form.reset();
      if (input.current) input.current.value = '';
      setNotice(`Se cargó «${saved.title}». ${DOCUMENT_AUDIENCE_LABEL[saved.audience]}.`);
    });
  }

  const active = docs.filter((d) => d.state === 'active');
  const withdrawn = docs.filter((d) => d.state === 'withdrawn');

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Documentos del barrio</h1>
          <p>Reglamento, formularios y actas de asamblea para leer o descargar.</p>
          {canManage && (
            <details className="como-funciona">
              <summary>Cómo funciona</summary>
              <p>
                Cada documento dice para quién es: los vecinos lo ven en el portal, el personal y la guardia en su panel,
                o todos. Un documento no se edita: si cambia, cargá el nuevo y retirá el viejo con el motivo. Al cargar uno
                para los vecinos, les llega un aviso al teléfono.
              </p>
            </details>
          )}
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      {canManage && (
        <NewItem label="Cargar un documento" open={docs.length === 0}>
          <form className="ficha formulario" onSubmit={submit} aria-label="Cargar un documento">
            <label className="campo fila-entera">
              <span>Título</span>
              <input name="title" maxLength={120} required />
            </label>
            <label className="campo">
              <span>Tipo</span>
              <select name="category" defaultValue="rules">
                {Object.entries(DOCUMENT_CATEGORY_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="campo">
              <span>Para quién es</span>
              <select name="audience" defaultValue="all">
                {Object.entries(DOCUMENT_AUDIENCE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="campo fila-entera">
              <span>Descripción (opcional)</span>
              <input name="description" maxLength={500} />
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
                {file ? `Listo: ${file.name} (${sizeText(dataUrlBytes(file.dataUrl))}).` : 'Hasta 2 MB.'}
              </small>
            </label>
            <div className="acciones fila-entera">
              <button className="boton" disabled={save.pending}>
                {save.pending ? 'Cargando…' : 'Cargar el documento'}
              </button>
            </div>
            {fileError && (
              <p className="aviso error fila-entera" role="alert">
                {fileError}
              </p>
            )}
            <ErrorNote message={save.error} />
          </form>
        </NewItem>
      )}

      {active.length === 0 ? (
        <p className="apagado">{canManage ? 'Todavía no cargaste ningún documento.' : 'Todavía no hay documentos.'}</p>
      ) : (
        <ul className="lista-seguros" aria-label="Documentos">
          {active.map((doc) => (
            <li key={doc.id}>
              <div>
                <strong>{doc.title}</strong> <span className="etiqueta">{DOCUMENT_CATEGORY_LABEL[doc.category]}</span>
                {doc.description && <span className="bloque">{doc.description}</span>}
                <span className="apagado bloque">
                  {canManage && `${DOCUMENT_AUDIENCE_LABEL[doc.audience]}. `}Cargado el {formatDayTime(doc.uploadedAt)}
                  {canManage && ` por ${doc.uploadedBy}`}.
                </span>
              </div>
              <div className="acciones">
                <a
                  className="boton chico secundario"
                  href={`/api/backend${base}/${doc.id}/file`}
                  target="_blank"
                  rel="noopener"
                >
                  Abrir {doc.contentType === 'application/pdf' ? 'PDF' : 'foto'} ({sizeText(doc.size)})
                </a>
                {canManage && (
                  <Withdraw
                    doc={doc}
                    onDone={async (reason) => {
                      await api('POST', `${base}/${doc.id}/withdraw`, { reason });
                      await reload();
                      setNotice(`Se retiró «${doc.title}». Ya nadie lo ve, salvo la administración.`);
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {canManage && withdrawn.length > 0 && (
        <details className="ficha">
          <summary>Retirados ({withdrawn.length})</summary>
          <ul className="lista-seguros">
            {withdrawn.map((doc) => (
              <li key={doc.id}>
                <div>
                  <strong>{doc.title}</strong>
                  <span className="apagado bloque">
                    Lo retiró {doc.withdrawnBy} el {doc.withdrawnAt ? formatDayTime(doc.withdrawnAt) : ''}: {doc.withdrawnReason}
                  </span>
                </div>
                <a
                  className="boton chico secundario"
                  href={`/api/backend${base}/${doc.id}/file`}
                  target="_blank"
                  rel="noopener"
                >
                  Abrir
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
