import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Gate, GuardPost } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { GatesView } from './gates-view';

export const metadata: Metadata = { title: 'Accesos y puestos' };

export default async function GatesPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.configure(community.actions)) notFound();
  const [gates, posts] = await Promise.all([
    apiGet<Gate[]>(`/communities/${communityId}/gates`),
    apiGet<GuardPost[]>(`/communities/${communityId}/guard-posts`),
  ]);
  return <GatesView communityId={communityId} gates={gates} posts={posts} />;
}
