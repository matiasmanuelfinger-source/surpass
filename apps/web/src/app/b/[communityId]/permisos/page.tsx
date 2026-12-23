import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { PermissionsView } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { PermissionsForm } from './permissions-form';

export const metadata: Metadata = { title: 'Permisos del personal y la guardia' };

/** Permisos ajustables por barrio. Qué se puede ajustar de cada rol lo dice la API. */
export default async function PermissionsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.configure(community.actions)) notFound();
  const initial = await apiGet<PermissionsView>(`/communities/${communityId}/permissions`);
  return <PermissionsForm communityId={communityId} initial={initial} />;
}
