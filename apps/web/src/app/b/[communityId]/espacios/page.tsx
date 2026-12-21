import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Amenity, Booking, WaitlistEntry } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { AmenitiesView } from './amenities-view';

export const metadata: Metadata = { title: 'Espacios comunes' };

/** La administración arma el SUM, las canchas o la parrilla y ve todas las reservas. */
export default async function AmenitiesPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.manageAmenities(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const [amenities, bookings, waitlist] = await Promise.all([
    apiGet<Amenity[]>(`${base}/amenities`),
    apiGet<Booking[]>(`${base}/bookings`),
    apiGet<WaitlistEntry[]>(`${base}/waitlist`),
  ]);
  return <AmenitiesView communityId={communityId} amenities={amenities} bookings={bookings} waitlist={waitlist} />;
}
