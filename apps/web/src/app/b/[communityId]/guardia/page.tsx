import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { CommunityEvent, CurfewRules, GuardBooking, Device, LookupAuthorization, ConsultationRequest, Emergency, Handover, InsideEntry, MovementList, PostOption, Shift } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { GuardDesk } from './guard-desk';
import { LATEST_SHOWN } from './settings';
import { TakePost } from './take-post';

export const metadata: Metadata = { title: 'Puesto de guardia' };

export default async function GuardPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.guardPost(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const { shift } = await apiGet<{ shift: Shift | null }>(`${base}/shifts/current`);
  if (!shift) {
    const posts = await apiGet<PostOption[]>(`${base}/guard/posts`);
    return <TakePost communityId={communityId} posts={posts} />;
  }
  const [inside, list, consultations, handover, emergencies, events, bookings, devices, expected, curfew] = await Promise.all([
    apiGet<InsideEntry[]>(`${base}/movements/inside`),
    // Quien ve todo el barrio recibe el día; la guardia, su turno. El puesto muestra solo lo último.
    apiGet<MovementList>(`${base}/movements?limit=${LATEST_SHOWN}`),
    apiGet<ConsultationRequest[]>(`${base}/consultation-requests`),
    apiGet<Handover>(`${base}/shifts/current/handover`),
    apiGet<Emergency[]>(`${base}/guard/emergencies`),
    apiGet<CommunityEvent[]>(`${base}/guard/events`),
    apiGet<GuardBooking[]>(`${base}/guard/bookings`),
    apiGet<Device[]>(`${base}/guard/devices`),
    apiGet<LookupAuthorization[]>(`${base}/guard/expected`),
    apiGet<CurfewRules>(`${base}/guard/curfew`),
  ]);
  return (
    <GuardDesk
      communityId={communityId}
      shift={shift}
      initialInside={inside}
      initialList={list}
      initialConsultations={consultations}
      initialHandover={handover}
      initialEmergencies={emergencies}
      initialEvents={events}
      initialBookings={bookings}
      initialExpected={expected}
      curfew={curfew}
      devices={devices}
      canOverride={can.overrideRejection(community.actions)}
      communityName={community.name}
    />
  );
}
