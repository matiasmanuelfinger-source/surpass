import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { CommunityBrand } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { BrandView } from './brand-view';

export const metadata: Metadata = { title: 'Marca del barrio' };

export default async function BrandPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.configure(community.actions)) notFound();
  const brand = await apiGet<CommunityBrand>(`/communities/${communityId}/brand`);
  return <BrandView communityId={communityId} brand={brand} />;
}
