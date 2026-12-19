import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Emergency, Portal } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { EmergencyButton } from './emergency-button';

export const metadata: Metadata = { title: 'Emergencia' };

/** Portal: el residente avisa una emergencia en su UF y ve cuándo la guardia va en camino. */
export default async function EmergencyPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.raiseEmergency(community.actions)) notFound();
  const [portal, mine] = await Promise.all([
    apiGet<Portal>(`/communities/${communityId}/portal`),
    apiGet<Emergency[]>(`/communities/${communityId}/emergencies/mine`),
  ]);
  if (portal.lots.length === 0) {
    return (
      <>
        <div className="encabezado">
          <h1>Emergencia</h1>
        </div>
        <div className="vacio">
          <strong>Hoy no figurás como residente de una UF</strong>
          Avisa una emergencia quien vive en la UF. Si tu UF está alquilada, avisa el inquilino.
        </div>
      </>
    );
  }
  return <EmergencyButton communityId={communityId} lots={portal.lots} initial={mine} />;
}
