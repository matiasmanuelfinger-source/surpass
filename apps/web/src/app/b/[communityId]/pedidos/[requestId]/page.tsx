import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { ServiceRequestDetail } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { RequestDetailView } from './request-detail-view';

export const metadata: Metadata = { title: 'Pedido' };

/** Un pedido o reclamo con su conversación. Quién lo puede ver lo decide la API. */
export default async function RequestPage({ params }: { params: Promise<{ communityId: string; requestId: string }> }) {
  const { communityId, requestId } = await params;
  const community = await getCommunity(communityId);
  if (!can.requests(community.actions)) notFound();
  const detail = await apiGet<ServiceRequestDetail>(`/communities/${communityId}/requests/${requestId}`);
  return <RequestDetailView communityId={communityId} detail={detail} staff={can.manageRequests(community.actions)} />;
}
