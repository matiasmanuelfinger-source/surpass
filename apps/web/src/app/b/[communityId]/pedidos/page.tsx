import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { REQUEST_CATEGORY_LABEL, REQUEST_STATUS_LABEL, REQUEST_STATUS_TAG, can, formatDayTime } from '@/lib/labels';
import type { Portal, ServiceRequest } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ResidentRequestsView } from './resident-requests-view';

export const metadata: Metadata = { title: 'Pedidos y reclamos' };

/**
 * Pedidos y reclamos. La administración, su personal y la intendencia ven la bandeja del barrio;
 * el vecino escribe por su UF y sigue sus pedidos.
 */
export default async function RequestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ estado?: string }>;
}) {
  const { communityId } = await params;
  const { estado } = await searchParams;
  const community = await getCommunity(communityId);
  const base = `/communities/${communityId}`;
  if (can.manageRequests(community.actions)) {
    const all = estado === 'todos';
    const requests = await apiGet<ServiceRequest[]>(`${base}/requests?status=${all ? 'all' : 'pending'}`);
    return <Inbox communityId={communityId} requests={requests} all={all} />;
  }
  if (!can.createRequests(community.actions)) notFound();
  const [portal, mine] = await Promise.all([
    apiGet<Portal>(`${base}/portal`),
    apiGet<ServiceRequest[]>(`${base}/requests/mine`),
  ]);
  return (
    <ResidentRequestsView
      communityId={communityId}
      lots={portal.lots.map((l) => ({ id: l.lotId, code: l.code }))}
      mine={mine}
    />
  );
}

function Inbox({ communityId, requests, all }: { communityId: string; requests: ServiceRequest[]; all: boolean }) {
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Pedidos y reclamos</h1>
          <p>Lo que escriben los vecinos desde el portal. Tomalo, contestá y cerralo cuando esté resuelto.</p>
        </div>
      </div>

      <nav className="pestanas" aria-label="Qué pedidos ver">
        <Link href="?" aria-current={all ? undefined : 'page'}>
          Pendientes
        </Link>
        <Link href="?estado=todos" aria-current={all ? 'page' : undefined}>
          Todos
        </Link>
      </nav>

      {requests.length === 0 ? (
        <div className="vacio">
          <strong>{all ? 'Todavía no hay pedidos' : 'No hay pedidos pendientes'}</strong>
          {all
            ? 'Cuando un vecino escriba desde el portal, su pedido aparece acá.'
            : 'Todo lo que escribieron los vecinos está resuelto o rechazado.'}
        </div>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Escrito</th>
                <th>UF</th>
                <th>Tipo</th>
                <th>Asunto</th>
                <th>Quién</th>
                <th>Estado</th>
                <th>Último movimiento</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => (
                <tr key={r.id}>
                  <td>{formatDayTime(r.createdAt)}</td>
                  <td>{r.lotCode}</td>
                  <td>{REQUEST_CATEGORY_LABEL[r.category]}</td>
                  <td>
                    <Link href={`/b/${communityId}/pedidos/${r.id}`}>{r.title}</Link>
                  </td>
                  <td>{r.createdByName}</td>
                  <td>
                    <span className={`etiqueta ${REQUEST_STATUS_TAG[r.status]}`}>{REQUEST_STATUS_LABEL[r.status]}</span>
                  </td>
                  <td>{r.updatesCount === 0 ? 'Sin respuesta' : formatDayTime(r.lastActivityAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
