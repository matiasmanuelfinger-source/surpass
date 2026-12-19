import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Checkpoint, PatrolRoute } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { PatrolTabs } from '../tabs';
import { PatrolSetupView } from './patrol-setup-view';

export const metadata: Metadata = { title: 'Puntos y recorridos' };

/** Para la administración y el jefe de seguridad: los puntos de control y los recorridos. */
export default async function PatrolSetupPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.managePatrols(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const [checkpoints, routes] = await Promise.all([
    apiGet<Checkpoint[]>(`${base}/checkpoints`),
    apiGet<PatrolRoute[]>(`${base}/patrol-routes`),
  ]);
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Rondas</h1>
          <p>Marcá los puntos del barrio por donde pasa la guardia, imprimí su código y armá los recorridos.</p>
        </div>
      </div>
      <PatrolTabs communityId={communityId} current="puntos" />
      <PatrolSetupView communityId={communityId} checkpoints={checkpoints} routes={routes} />
    </>
  );
}
