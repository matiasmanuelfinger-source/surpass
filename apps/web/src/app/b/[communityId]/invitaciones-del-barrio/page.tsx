import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { CommunityAuthorization } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { CommunityInvitationsView } from './community-invitations-view';

export const metadata: Metadata = { title: 'Invitaciones del barrio' };

type Asked = { q?: string; estado?: string };

/**
 * Las invitaciones y autorizaciones de todas las UF, para la administración, su personal y el jefe
 * de seguridad. La administración y el jefe de seguridad las anulan con motivo y les ponen una hora
 * propia de toque de queda.
 */
export default async function CommunityInvitationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<Asked>;
}) {
  const { communityId } = await params;
  const asked = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.allInvitations(community.actions)) notFound();

  const q = typeof asked.q === 'string' ? asked.q.trim() : '';
  const all = asked.estado === 'todas';
  const query = new URLSearchParams();
  if (q) query.set('q', q);
  if (all) query.set('estado', 'todas');
  const result = await apiSearch<CommunityAuthorization[]>(
    `/communities/${communityId}/authorizations${query.size > 0 ? `?${query}` : ''}`,
  );

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Invitaciones del barrio</h1>
          <p>Las invitaciones y autorizaciones que dieron los vecinos de todas las UF.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>
              Las crea cada vecino desde el portal. Acá se ven las que todavía pueden servir; con «Ver también las
              anuladas y vencidas» se ven todas. Anular una corta su QR y su enlace al instante, y el vecino ve el
              motivo. La hora propia de toque de queda manda sobre la del tipo de visita, la de la UF y la de la
              persona.
            </p>
          </details>
        </div>
      </div>

      <form className="filtros" method="get" aria-label="Buscar invitaciones">
        <div className="campo">
          <label htmlFor="invitaciones-q">Nombre, documento o UF</label>
          <input id="invitaciones-q" name="q" defaultValue={q} maxLength={80} />
        </div>
        <label className="casilla">
          <input type="checkbox" name="estado" value="todas" defaultChecked={all} /> Ver también las anuladas y vencidas
        </label>
        <button type="submit" className="boton">
          Buscar
        </button>
      </form>

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudieron leer las invitaciones. {result.error}
        </p>
      ) : (
        <CommunityInvitationsView
          communityId={communityId}
          items={result.data}
          canManage={can.manageInvitations(community.actions)}
          searched={q !== '' || all}
        />
      )}
    </>
  );
}
