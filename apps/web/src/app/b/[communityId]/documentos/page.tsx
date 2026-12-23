import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { CommunityDocument } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { DocumentsView } from './documents-view';

export const metadata: Metadata = { title: 'Documentos' };

/** Documentos del barrio: la administración los carga; cada uno lee los que son para él. */
export default async function DocumentsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.documents(community.actions)) notFound();
  const initial = await apiGet<CommunityDocument[]>(`/communities/${communityId}/documents`);
  return <DocumentsView communityId={communityId} canManage={can.manageDocuments(community.actions)} initial={initial} />;
}
