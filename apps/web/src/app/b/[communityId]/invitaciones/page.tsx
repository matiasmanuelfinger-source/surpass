import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Authorization, Portal } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { InvitationsView } from './invitations-view';

export const metadata: Metadata = { title: 'Invitaciones' };

/** Portal del propietario: invitar y ver las autorizaciones de su lote. */
export default async function InvitationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ lote?: string }>;
}) {
  const { communityId } = await params;
  const { lote } = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.invite(community.actions)) notFound();
  const portal = await apiGet<Portal>(`/communities/${communityId}/portal`);
  if (portal.lots.length === 0) {
    return (
      <>
        <div className="encabezado">
          <h1>Invitaciones</h1>
        </div>
        <div className="vacio">
          <strong>Tu cuenta no está unida a un lote vigente</strong>
          Para invitar tenés que figurar como residente de un lote en el padrón. Hablá con la administración del barrio.
        </div>
      </>
    );
  }
  const lot = portal.lots.find((l) => l.lotId === lote) ?? portal.lots[0];
  const path = `/communities/${communityId}/lots/${lot.lotId}/authorizations`;
  return (
    <InvitationsView
      key={lot.lotId}
      communityId={communityId}
      communityName={community.name}
      lots={portal.lots}
      lot={lot}
      rules={portal.rules}
      path={path}
      initial={await apiGet<Authorization[]>(path)}
    />
  );
}
