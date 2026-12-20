'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  REQUEST_CATEGORY_LABEL,
  REQUEST_STATUS_LABEL,
  REQUEST_STATUS_TAG,
  formatDayTime,
  requestIsClosed,
} from '@/lib/labels';
import type { RequestStatus, ServiceRequestDetail } from '@/lib/types';
import { PhotoStrip } from '@/components/attached-photos';

const STATUSES = Object.keys(REQUEST_STATUS_LABEL) as RequestStatus[];

/** Un pedido con su conversación y, mientras se pueda, el lugar para responder. */
export function RequestDetailView({
  communityId,
  detail,
  staff,
}: {
  communityId: string;
  detail: ServiceRequestDetail;
  /** Atiende pedidos: puede cambiar el estado. */
  staff: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const closed = requestIsClosed(detail.status);
  // Cerrado, la administración solo puede escribir si lo vuelve a abrir.
  const choices = closed ? STATUSES.filter((s) => !requestIsClosed(s)) : STATUSES.filter((s) => s !== detail.status);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    const status = String(data.get('status') ?? '');
    void form.run(async () => {
      await api('POST', `/communities/${communityId}/requests/${detail.id}/updates`, {
        message: String(data.get('message') ?? '').trim(),
        ...(status ? { status } : {}),
      });
      element.reset();
      router.refresh();
    });
  }

  return (
    <>
      <Link className="miga" href={`/b/${communityId}/pedidos`}>
        Volver a los pedidos
      </Link>
      <div className="encabezado">
        <div>
          <h1>{detail.title}</h1>
          <p>
            {REQUEST_CATEGORY_LABEL[detail.category]}, UF {detail.lotCode}. Lo escribió {detail.createdByName} el{' '}
            {formatDayTime(detail.createdAt)}.
          </p>
        </div>
        <span className={`etiqueta ${REQUEST_STATUS_TAG[detail.status]}`}>{REQUEST_STATUS_LABEL[detail.status]}</span>
      </div>

      <ol className="conversacion" aria-label="Conversación">
        <li>
          <p className="conversacion-quien">
            <strong>{detail.createdByName}</strong>
            <span className="apagado">{formatDayTime(detail.createdAt)}</span>
          </p>
          <p className="conversacion-texto">{detail.description}</p>
          <PhotoStrip
            count={detail.photos}
            base={`/api/backend/communities/${communityId}/requests/${detail.id}/photos`}
            noun="del pedido"
          />
        </li>
        {detail.updates.map((u) => (
          <li key={u.id} className={u.fromStaff ? 'de-la-administracion' : undefined}>
            <p className="conversacion-quien">
              <strong>{u.authorName}</strong>
              {u.fromStaff && <span className="apagado">Administración</span>}
              <span className="apagado">{formatDayTime(u.createdAt)}</span>
            </p>
            <p className="conversacion-texto">{u.message}</p>
            {u.status && (
              <p className="conversacion-estado">
                Pasó a{' '}
                <span className={`etiqueta ${REQUEST_STATUS_TAG[u.status]}`}>{REQUEST_STATUS_LABEL[u.status]}</span>
              </p>
            )}
          </li>
        ))}
      </ol>

      {closed && (
        <p className="aviso">
          {staff
            ? 'Este pedido está cerrado. Para escribir de nuevo, volvé a abrirlo al responder.'
            : 'Este pedido está cerrado. Si el problema sigue, abrí uno nuevo.'}
        </p>
      )}

      {(staff || !closed) && (
        <form className="ficha" aria-labelledby={`${id}-responder`} onSubmit={send}>
          <h2 id={`${id}-responder`}>Responder</h2>
          <div className="ficha-campos">
            <div className="campo">
              <label htmlFor={`${id}-mensaje`}>Mensaje</label>
              <textarea id={`${id}-mensaje`} name="message" rows={3} required maxLength={2000} />
            </div>
            {staff && (
              <div className="campo angosto">
                <label htmlFor={`${id}-estado`}>Estado</label>
                <select id={`${id}-estado`} name="status" defaultValue={closed ? choices[0] : ''} key={detail.status}>
                  {!closed && <option value="">Dejarlo {REQUEST_STATUS_LABEL[detail.status].toLowerCase()}</option>}
                  {choices.map((s) => (
                    <option key={s} value={s}>
                      {REQUEST_STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Enviando…' : 'Enviar respuesta'}
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
}
