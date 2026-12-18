import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { LotListItem } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { RegistryView } from './registry-view';

export const metadata: Metadata = { title: 'Padrón' };

export default async function RegistryPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.readRegistry(community.actions)) notFound();
  const lots = await apiGet<LotListItem[]>(`/communities/${communityId}/lots`);
  return <RegistryView communityId={communityId} lots={lots} canWrite={can.writeRegistry(community.actions)} />;
}
