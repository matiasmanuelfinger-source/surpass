import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { LotListItem, Parcel, Shift } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ParcelsView } from './parcels-view';

export const metadata: Metadata = { title: 'Paquetes' };

/** Paquetería: la guardia recibe y entrega; la administración ve lo que espera y el historial. */
export default async function ParcelsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ ver?: string }>;
}) {
  const { communityId } = await params;
  const { ver } = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.parcels(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const receives = can.receiveParcels(community.actions);
  const showHistory = ver === 'historial';
  const [waiting, history, lots, shift] = await Promise.all([
    apiGet<Parcel[]>(`${base}/parcels`),
    showHistory ? apiGet<Parcel[]>(`${base}/parcels?state=all`) : Promise.resolve(null),
    receives ? apiGet<LotListItem[]>(`${base}/lots`) : Promise.resolve([]),
    receives ? apiGet<{ shift: Shift | null }>(`${base}/shifts/current`).then((r) => r.shift) : Promise.resolve(null),
  ]);
  return (
    <ParcelsView
      communityId={communityId}
      communityName={community.name}
      waiting={waiting}
      history={history}
      lots={lots.map((l) => ({ id: l.id, code: l.code }))}
      receives={receives}
      shift={shift}
    />
  );
}
