'use client';

import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { LOGBOOK_KIND_LABEL, formatDayTime } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { LogbookEntry, LogbookKind, LogbookList, Shift } from '@/lib/types';
import { PhotoField } from '../guardia/photo-field';

const WRITABLE: Exclude<LogbookKind, 'handover'>[] = ['general', 'incident', 'maintenance'];
const MAX_PHOTOS = 3;
/** El libro cambia poco: alcanza con mirarlo cada 5 segundos. */
const POLL_MS = 5000;

/** Una novedad, como se lee en el libro y en el traspaso de turno. */
export function LogbookItem({ entry, communityId }: { entry: LogbookEntry; communityId: string }) {
  const photoUrl = (position: number) => `/api/backend/communities/${communityId}/logbook/entries/${entry.id}/photos/${position}`;
  return (
    <li className={`novedad ${entry.kind}`}>
      <div className="novedad-cabeza">
        <span className={`etiqueta tipo-${entry.kind}`}>{LOGBOOK_KIND_LABEL[entry.kind]}</span>
        <time dateTime={entry.createdAt}>{formatDayTime(entry.createdAt)}</time>
        <span className="apagado">
          {entry.authorName} · {entry.guardPostName}, {entry.gateName}
        </span>
      </div>
      <p className="novedad-texto">{entry.body}</p>
      {entry.photos > 0 && (
        <div className="novedad-fotos">
          {Array.from({ length: entry.photos }, (_, i) => i + 1).map((position) => (
            <a key={position} href={photoUrl(position)} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photoUrl(position)} alt={`Foto ${position} de la novedad de ${entry.authorName}`} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {entry.handover && (
        <p className="novedad-traspaso">
          {entry.handover.readBy && entry.handover.readAt
            ? `Recibió el puesto ${entry.handover.readBy} y dejó constancia de haberla leído el ${formatDayTime(entry.handover.readAt)}.`
            : 'Todavía nadie dejó constancia de haberla leído.'}
        </p>
      )}
    </li>
  );
}

export function LogbookView({
  communityId,
  path,
  initial,
  shift,
  seesAll,
  filters,
}: {
  communityId: string;
  path: string;
  initial: LogbookList;
  /** Turno abierto de quien mira, si puede escribir en el libro. */
  shift: Shift | null;
  seesAll: boolean;
  filters: { from: string; to: string; postId: string; kind: LogbookKind | '' };
}) {
  const id = useId();
  const { data, stale, refresh } = useLive<LogbookList>(path, initial, POLL_MS);
  const [kind, setKind] = useState<(typeof WRITABLE)[number]>('general');
  const [body, setBody] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const { pending, error, run } = useSubmit();
  const filtered = Boolean(filters.from || filters.postId || filters.kind);

  const save = () =>
    run(async () => {
      setSaved(false);
      await api('POST', `/communities/${communityId}/logbook/entries`, { kind, body, photos });
      setBody('');
      setPhotos([]);
      setKind('general');
      setSaved(true);
      await refresh();
    });

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Libro de novedades</h1>
          <p>
            {seesAll
              ? filters.from
                ? 'Novedades de la guardia en el período elegido, lo más nuevo primero.'
                : 'Novedades de la guardia en los últimos 7 días, lo más nuevo primero.'
              : 'Novedades de todos los puestos en las últimas 48 horas, lo más nuevo primero.'}
          </p>
        </div>
      </div>

      {shift && (
        <form
          className="ficha libro-nueva"
          aria-labelledby={`${id}-titulo`}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h2 id={`${id}-titulo`}>Nueva novedad</h2>
          <p className="apagado">
            Queda a tu nombre, en {shift.guardPostName}. Lo que se escribe en el libro no se cambia ni se borra: para
            aclarar algo, escribí otra novedad.
          </p>
          <div className="ficha-campos">
            <fieldset className="opciones">
              <legend>Tipo</legend>
              {WRITABLE.map((option) => (
                <label key={option}>
                  <input type="radio" name={`${id}-tipo`} checked={kind === option} onChange={() => setKind(option)} />
                  {LOGBOOK_KIND_LABEL[option]}
                </label>
              ))}
            </fieldset>
            <div className="campo">
              <label htmlFor={`${id}-texto`}>Qué pasó</label>
              <textarea
                id={`${id}-texto`}
                rows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={2000}
                required
              />
            </div>
            {photos.length > 0 && (
              <ul className="libro-fotos" aria-label="Fotos de la novedad">
                {photos.map((photo, index) => (
                  <li key={photo.slice(-24) + index}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photo} alt={`Foto ${index + 1} de la novedad`} />
                    <button
                      type="button"
                      className="boton chico secundario"
                      onClick={() => setPhotos(photos.filter((_, i) => i !== index))}
                    >
                      Quitar la foto {index + 1}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {photos.length < MAX_PHOTOS && (
              <PhotoField key={photos.length} value={null} onChange={(photo) => photo && setPhotos([...photos, photo])} />
            )}
            <ErrorNote message={error} />
            {saved && (
              <p className="aviso exito" role="status">
                Novedad guardada en el libro.
              </p>
            )}
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={pending}>
                Guardar en el libro
              </button>
            </div>
          </div>
        </form>
      )}

      {seesAll && (
        <form className="filtros" method="get" aria-label="Filtrar el libro">
          <div className="campo angosto">
            <label htmlFor={`${id}-desde`}>Desde</label>
            <input id={`${id}-desde`} type="date" name="desde" defaultValue={filters.from} />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-hasta`}>Hasta</label>
            <input id={`${id}-hasta`} type="date" name="hasta" defaultValue={filters.to} />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-puesto`}>Puesto</label>
            <select id={`${id}-puesto`} name="puesto" defaultValue={filters.postId}>
              <option value="">Todos</option>
              {data.posts.map((post) => (
                <option key={post.id} value={post.id}>
                  {post.name} ({post.gateName})
                </option>
              ))}
            </select>
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-tipo-filtro`}>Tipo</label>
            <select id={`${id}-tipo-filtro`} name="tipo" defaultValue={filters.kind}>
              <option value="">Todos</option>
              {(Object.keys(LOGBOOK_KIND_LABEL) as LogbookKind[]).map((option) => (
                <option key={option} value={option}>
                  {LOGBOOK_KIND_LABEL[option]}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="boton secundario">
            Ver
          </button>
        </form>
      )}

      {stale && (
        <p className="aviso nota" role="status">
          Sin conexión con el servidor. Lo que ves puede estar desactualizado.
        </p>
      )}

      {data.entries.length === 0 ? (
        <div className="vacio">
          <strong>{filtered ? 'No hay novedades con esos filtros' : 'El libro no tiene novedades en este período'}</strong>
          {shift
            ? 'Lo que escribas arriba aparece acá y lo ve el resto de la guardia.'
            : 'Cuando la guardia escriba una novedad, aparece acá.'}
        </div>
      ) : (
        <>
          <ol className="libro" aria-label="Novedades">
            {data.entries.map((entry) => (
              <LogbookItem key={entry.id} entry={entry} communityId={communityId} />
            ))}
          </ol>
          {data.total > data.entries.length && (
            <p className="apagado">
              Se muestran las {data.entries.length} más nuevas de {data.total}. Achicá el período para ver el resto.
            </p>
          )}
        </>
      )}
    </>
  );
}
