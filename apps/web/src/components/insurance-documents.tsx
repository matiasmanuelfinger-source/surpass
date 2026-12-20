'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatDate, formatDayTime } from '@/lib/labels';
import type { InsuranceDocument } from '@/lib/types';

/** Tope que acepta la API. Una foto se achica antes; un PDF va como está. */
export const MAX_BYTES = 2_000_000;
/** Lado mayor de la foto de una póliza: se tiene que poder leer la letra chica. */
const MAX_SIDE = 1800;

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function photoToJpeg(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

/** Bytes que ocupa un data URL ya armado, sin el encabezado. */
export const dataUrlBytes = (dataUrl: string) => Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);

export const sizeText = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1).replace('.', ',')} MB`;

/**
 * Seguros y ART de un obrero o de una persona del padrón: todos los cargados, vencidos y vigentes,
 * con su archivo para abrir. Quien puede cargar ve además el formulario: un PDF o una foto, que en
 * un teléfono se saca con la cámara.
 */
export function InsuranceDocuments({
  communityId,
  path,
  who,
  canUpload,
  onUploaded,
}: {
  communityId: string;
  /** Ruta de la API de los seguros de esta persona, sin `/communities/...` adelante. */
  path: string;
  who: string;
  canUpload: boolean;
  onUploaded?: () => void;
}) {
  const id = useId();
  const base = `/communities/${communityId}`;
  const [docs, setDocs] = useState<InsuranceDocument[] | null>(null);
  const [file, setFile] = useState<{ dataUrl: string; name: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = useSubmit();
  const save = useSubmit();

  useEffect(() => {
    void load.run(async () => setDocs(await api<InsuranceDocument[]>('GET', `${base}/${path}`)));
    // Se lee una vez al abrir; después de cargar uno se vuelve a leer a mano.
  }, [base, path]);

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
      setFileError('Elegí el PDF o sacale una foto a la póliza.');
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    void save.run(async () => {
      const saved = await api<InsuranceDocument>('POST', `${base}/${path}`, {
        file: file.dataUrl,
        fileName: file.name,
        insurer: String(data.get('insurer') ?? ''),
        policyNumber: String(data.get('policyNumber') ?? ''),
        validUntil: String(data.get('validUntil') ?? ''),
      });
      setDocs(await api<InsuranceDocument[]>('GET', `${base}/${path}`));
      setFile(null);
      form.reset();
      if (input.current) input.current.value = '';
      setNotice(`Seguro guardado: vence el ${formatDate(saved.validUntil)}.`);
      onUploaded?.();
    });
  }

  return (
    <section className="seguros" aria-label={`Seguros y ART de ${who}`}>
      <h3>Seguros y ART de {who}</h3>
      <ErrorNote message={load.error} />
      {docs === null ? (
        !load.error && <p className="apagado">Cargando…</p>
      ) : docs.length === 0 ? (
        <p className="apagado">Todavía no tiene ningún seguro cargado.</p>
      ) : (
        <ul className="lista-seguros">
          {docs.map((doc) => (
            <li key={doc.id}>
              <div>
                <strong>Vence el {formatDate(doc.validUntil)}</strong>{' '}
                <span className={`etiqueta ${doc.state === 'valid' ? 'verde' : 'roja'}`}>
                  {doc.state === 'valid' ? 'Vigente' : 'Vencido'}
                </span>
                <span className="apagado bloque">
                  {[doc.insurer, doc.policyNumber && `póliza ${doc.policyNumber}`].filter(Boolean).join(', ') ||
                    'Sin aseguradora cargada'}
                </span>
                <span className="apagado bloque">
                  Lo cargó {doc.uploadedBy} el {formatDayTime(doc.uploadedAt)}
                </span>
              </div>
              <a
                className="boton chico secundario"
                href={`/api/backend${base}/insurance-documents/${doc.id}/file`}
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
        <form className="formulario" onSubmit={submit} aria-label={`Cargar un seguro de ${who}`}>
          <label className="campo fila-entera">
            <span>PDF o foto de la póliza</span>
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
                : 'Desde el teléfono podés sacarle una foto. Hasta 2 MB.'}
            </small>
          </label>
          <label className="campo">
            <span>Aseguradora o ART</span>
            <input name="insurer" maxLength={120} />
          </label>
          <label className="campo angosto">
            <span>Número de póliza</span>
            <input name="policyNumber" maxLength={60} />
          </label>
          <label className="campo angosto">
            <span>Vence el</span>
            <input name="validUntil" type="date" required />
          </label>
          <div className="acciones fila-entera">
            <button className="boton" disabled={save.pending}>
              {save.pending ? 'Guardando…' : 'Guardar seguro'}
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
