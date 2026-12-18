import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { LotDetail } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { LotView } from './lot-view';

export const metadata: Metadata = { title: 'Lote' };

export default async function LotPage({ params }: { params: Promise<{ communityId: string; lotId: string }> }) {
  const { communityId, lotId } = await params;
  const community = await getCommunity(communityId);
  if (!can.readRegistry(community.actions)) notFound();
  const lot = await apiGet<LotDetail>(`/communities/${communityId}/lots/${lotId}`);
  return (
    <>
      <Link className="miga" href={`/b/${communityId}/padron`}>
        Volver al padrón
      </Link>
      <LotView
        communityId={communityId}
        communityName={community.name}
        lot={lot}
        canWrite={can.writeRegistry(community.actions)}
        canGrantPortal={can.grantPortal(community.actions)}
      />
    </>
  );
}
