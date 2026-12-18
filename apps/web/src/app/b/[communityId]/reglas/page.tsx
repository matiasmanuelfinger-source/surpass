import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { AccessRulesView } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { RulesForm } from './rules-form';

export const metadata: Metadata = { title: 'Reglas de acceso' };

/** Reglas de acceso del barrio. Entre qué valores se mueve cada una lo dice la API. */
export default async function AccessRulesPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.configure(community.actions)) notFound();
  const initial = await apiGet<AccessRulesView>(`/communities/${communityId}/access-rules`);
  return <RulesForm communityId={communityId} initial={initial} />;
}
