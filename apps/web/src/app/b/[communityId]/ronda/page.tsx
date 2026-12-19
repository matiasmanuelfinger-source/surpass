import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { PatrolRound, PatrolRoute } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { MyRoundView } from './my-round-view';

export const metadata: Metadata = { title: 'Mi ronda' };

/** Para quien recorre el barrio: elegir un recorrido, marcar los puntos y terminar la ronda. */
export default async function MyRoundPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.walkPatrols(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const [routes, current] = await Promise.all([
    apiGet<PatrolRoute[]>(`${base}/patrol-routes`),
    apiGet<{ round: PatrolRound | null }>(`${base}/patrols/current`),
  ]);
  return <MyRoundView communityId={communityId} routes={routes} initial={current.round} />;
}
