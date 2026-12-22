import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { REQUEST_CATEGORY_LABEL, REQUEST_STATUS_LABEL, REQUEST_STATUS_TAG, can, formatDayTime } from '@/lib/labels';
import type { Portal, ServiceRequest } from '@/lib/types';
import { apiGet, getCommunity, getMe } from '@/server/api';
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
    const view: InboxView = estado === 'todos' ? 'all' : estado === 'mios' ? 'mine' : 'pending';
    const [requests, me] = await Promise.all([
      apiGet<ServiceRequest[]>(`${base}/requests?status=${view === 'all' ? 'all' : 'pending'}`),
      getMe(),
    ]);
    const shown = view === 'mine' ? requests.filter((r) => r.assignedTo?.userId === me.id) : requests;
    return <Inbox communityId={communityId} requests={shown} view={view} />;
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

type InboxView = 'pending' | 'mine' | 'all';

const EMPTY: Record<InboxView, [string, string]> = {
  pending: ['No hay pedidos pendientes', 'Todo lo que escribieron los vecinos está resuelto o rechazado.'],
  mine: ['No tenés pedidos asignados', 'Cuando te asignen uno pendiente, aparece acá.'],
  all: ['Todavía no hay pedidos', 'Cuando un vecino escriba desde el portal, su pedido aparece acá.'],
};

function Inbox({ communityId, requests, view }: { communityId: string; requests: ServiceRequest[]; view: InboxView }) {
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Pedidos y reclamos</h1>
          <p>Lo que escriben los vecinos desde el portal. Tomalo, contestá y cerralo cuando esté resuelto.</p>
        </div>
      </div>

      <nav className="pestanas" aria-label="Qué pedidos ver">
        <Link href="?" aria-current={view === 'pending' ? 'page' : undefined}>
          Pendientes
        </Link>
        <Link href="?estado=mios" aria-current={view === 'mine' ? 'page' : undefined}>
          Asignados a mí
        </Link>
        <Link href="?estado=todos" aria-current={view === 'all' ? 'page' : undefined}>
          Todos
        </Link>
      </nav>

      {requests.length === 0 ? (
        <div className="vacio">
          <strong>{EMPTY[view][0]}</strong>
          {EMPTY[view][1]}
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
                <th>Lo atiende</th>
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
                  <td>{r.assignedTo?.fullName ?? <span className="apagado">Sin asignar</span>}</td>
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
