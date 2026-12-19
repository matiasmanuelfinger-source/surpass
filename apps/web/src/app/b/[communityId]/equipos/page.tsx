import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Device, Gate, GuardPost, VehicleTag } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { DevicesView } from './devices-view';

export const metadata: Metadata = { title: 'Equipos' };

export default async function DevicesPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.manageDevices(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const [devices, tags, gates, posts] = await Promise.all([
    apiGet<Device[]>(`${base}/devices`),
    apiGet<VehicleTag[]>(`${base}/vehicle-tags`),
    apiGet<Gate[]>(`${base}/gates`),
    apiGet<GuardPost[]>(`${base}/guard-posts`),
  ]);
  const gateName = new Map(gates.map((g) => [g.id, g.name]));
  const postOptions = posts
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, label: `${p.name} (${gateName.get(p.gateId) ?? 'acceso'})` }));
  return <DevicesView communityId={communityId} devices={devices} tags={tags} posts={postOptions} />;
}
