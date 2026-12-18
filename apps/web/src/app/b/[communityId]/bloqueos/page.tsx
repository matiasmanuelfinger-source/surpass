import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Block } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { BlocksView } from './blocks-view';

export const metadata: Metadata = { title: 'Bloqueos' };

export default async function BlocksPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.manageBlocks(community.actions)) notFound();
  const blocks = await apiGet<Block[]>(`/communities/${communityId}/blocks`);
  return <BlocksView communityId={communityId} blocks={blocks} />;
}
