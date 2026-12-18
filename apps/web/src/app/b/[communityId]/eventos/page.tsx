import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { CommunityEvent, Portal } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { EventsView } from './events-view';

export const metadata: Metadata = { title: 'Eventos' };

/** Portal del propietario: armar un festejo en la UF con su lista de invitados. */
export default async function EventsPage({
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
          <h1>Eventos</h1>
        </div>
        <div className="vacio">
          <strong>Tu cuenta no está unida a una UF vigente</strong>
          Para armar un evento tenés que figurar como residente de una UF en el padrón. Hablá con la administración del
          barrio.
        </div>
      </>
    );
  }
  const lot = portal.lots.find((l) => l.lotId === lote) ?? portal.lots[0];
  const path = `/communities/${communityId}/lots/${lot.lotId}/events`;
  return (
    <EventsView
      key={lot.lotId}
      communityId={communityId}
      communityName={community.name}
      lots={portal.lots}
      lot={lot}
      today={portal.rules.today}
      path={path}
      initial={await apiGet<CommunityEvent[]>(path)}
    />
  );
}
