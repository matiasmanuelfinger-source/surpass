import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Amenity, Booking, Portal, WaitlistEntry } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { BookingsView } from './bookings-view';

export const metadata: Metadata = { title: 'Reservas' };

/** Portal del vecino: reservar el SUM, una cancha o la parrilla para su UF. */
export default async function BookingsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.book(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const [amenities, portal, mine, waits] = await Promise.all([
    apiGet<Amenity[]>(`${base}/amenities`),
    apiGet<Portal>(`${base}/portal`),
    apiGet<Booking[]>(`${base}/bookings/mine`),
    apiGet<WaitlistEntry[]>(`${base}/waitlist/mine`),
  ]);
  return (
    <BookingsView
      communityId={communityId}
      amenities={amenities}
      lots={portal.lots.map((l) => ({ id: l.lotId, code: l.code }))}
      mine={mine}
      waits={waits}
    />
  );
}
