import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { LotListItem, Work } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { WorksView } from './works-view';

export const metadata: Metadata = { title: 'Obras' };

export default async function WorksPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.manageWorks(community.actions)) notFound();
  const [works, lots] = await Promise.all([
    apiGet<Work[]>(`/communities/${communityId}/works`),
    apiGet<LotListItem[]>(`/communities/${communityId}/lots`),
  ]);
  return <WorksView communityId={communityId} works={works} lots={lots.map((l) => ({ id: l.id, code: l.code }))} />;
}
