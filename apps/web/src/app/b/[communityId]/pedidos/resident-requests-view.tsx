'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { PhotoPicker } from '@/components/attached-photos';
import { ErrorNote, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  REQUEST_CATEGORY_LABEL,
  REQUEST_STATUS_LABEL,
  REQUEST_STATUS_TAG,
  formatDayTime,
  requestIsClosed,
} from '@/lib/labels';
import type { RequestCategory, ServiceRequest } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const CATEGORIES = Object.entries(REQUEST_CATEGORY_LABEL) as [RequestCategory, string][];

/** Portal del vecino: escribir un pedido o reclamo por su UF y ver cómo va cada uno. */
export function ResidentRequestsView({
  communityId,
  lots,
  mine,
}: {
  communityId: string;
  lots: { id: string; code: string }[];
  mine: ServiceRequest[];
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void form.run(async () => {
      setNotice(null);
      const made = await api<ServiceRequest>('POST', `/communities/${communityId}/requests`, {
        lotId: text(data, 'lotId'),
        category: text(data, 'category'),
        title: text(data, 'title'),
        description: text(data, 'description'),
        photos,
      });
      setNotice(`Tu pedido «${made.title}» le llegó a la administración. Te van a contestar acá.`);
      element.reset();
      setPhotos([]);
      router.refresh();
    });
  }

  if (lots.length === 0) {
    return (
      <>
        <div className="encabezado">
          <h1>Pedidos y reclamos</h1>
        </div>
        <div className="vacio">
          <strong>Tu cuenta no está unida a una UF vigente</strong>
          Pedile a la administración que revise tus datos en el padrón.
        </div>
      </>
    );
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Pedidos y reclamos</h1>
          <p>Contale a la administración qué pasa en tu UF o en el barrio, y seguí acá cómo avanza.</p>
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <NewItem label="Nuevo pedido o reclamo" open={mine.length === 0}>
        <form className="ficha" aria-labelledby={`${id}-nuevo`} onSubmit={send}>
          <h2 id={`${id}-nuevo`}>Nuevo pedido o reclamo</h2>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo angosto">
                <label htmlFor={`${id}-tipo`}>Tipo</label>
                <select id={`${id}-tipo`} name="category" defaultValue="maintenance">
                  {CATEGORIES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {lots.length > 1 ? (
                <div className="campo angosto">
                  <label htmlFor={`${id}-uf`}>UF</label>
                  <select id={`${id}-uf`} name="lotId" defaultValue={lots[0].id}>
                    {lots.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.code}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <input type="hidden" name="lotId" value={lots[0].id} />
              )}
              <div className="campo">
                <label htmlFor={`${id}-asunto`}>Asunto</label>
                <input
                  id={`${id}-asunto`}
                  name="title"
                  required
                  maxLength={120}
                  placeholder="Luz de la calle quemada frente a mi casa"
                />
              </div>
            </div>
            <div className="campo">
              <label htmlFor={`${id}-texto`}>Qué pasa</label>
              <textarea id={`${id}-texto`} name="description" rows={4} required maxLength={2000} />
            </div>
            <PhotoPicker photos={photos} onChange={setPhotos} noun="del pedido" />
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Enviando…' : 'Enviar el pedido'}
              </button>
            </div>
          </div>
        </form>
      </NewItem>

      <section className="seccion" aria-labelledby={`${id}-mios`}>
        <h2 id={`${id}-mios`}>Mis pedidos ({mine.length})</h2>
        {mine.length === 0 ? (
          <div className="vacio">
            <strong>Todavía no escribiste ningún pedido</strong>
            Lo que escribas acá le llega a la administración del barrio.
          </div>
        ) : (
          mine.map((r) => (
            <article
              key={r.id}
              className={`obra pedido${requestIsClosed(r.status) ? ' closed' : ''}`}
              aria-label={`Pedido ${r.title}`}
            >
              <div className="obra-cabeza">
                <h3>
                  <Link href={`/b/${communityId}/pedidos/${r.id}`}>{r.title}</Link>
                </h3>
                <span className={`etiqueta ${REQUEST_STATUS_TAG[r.status]}`}>{REQUEST_STATUS_LABEL[r.status]}</span>
              </div>
              <p>
                {REQUEST_CATEGORY_LABEL[r.category]}, UF {r.lotCode}
              </p>
              <p className="apagado">
                Lo escribió {r.createdByName} el {formatDayTime(r.createdAt)}.{' '}
                {r.updatesCount === 0
                  ? 'Todavía sin respuesta.'
                  : `${r.updatesCount} ${r.updatesCount === 1 ? 'mensaje' : 'mensajes'}, el último el ${formatDayTime(r.lastActivityAt)}.`}
              </p>
            </article>
          ))
        )}
      </section>
    </>
  );
}
