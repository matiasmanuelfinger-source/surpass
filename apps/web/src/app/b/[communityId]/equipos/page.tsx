import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Device, Gate, GuardPost, Sector, VehicleTag } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { DevicesView } from './devices-view';

export const metadata: Metadata = { title: 'Equipos' };

export default async function DevicesPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.viewDevices(community.actions)) notFound();
  const canManage = can.manageDevices(community.actions);
  const canTags = can.manageTags(community.actions);
  const base = `/communities/${communityId}`;
  const [devices, tags, gates, posts, sectors] = await Promise.all([
    apiGet<Device[]>(`${base}/devices`),
    canTags ? apiGet<VehicleTag[]>(`${base}/vehicle-tags`) : Promise.resolve([] as VehicleTag[]),
    // Los puestos hacen falta solo para dar de alta un equipo, que es tarea de soporte.
    canManage ? apiGet<Gate[]>(`${base}/gates`) : Promise.resolve([] as Gate[]),
    canManage ? apiGet<GuardPost[]>(`${base}/guard-posts`) : Promise.resolve([] as GuardPost[]),
    // Un equipo también puede ir en un sector (gimnasio, sauna, SUM).
    canManage ? apiGet<Sector[]>(`${base}/sectors`) : Promise.resolve([] as Sector[]),
  ]);
  const gateName = new Map(gates.map((g) => [g.id, g.name]));
  const postOptions = posts
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, label: `${p.name} (${gateName.get(p.gateId) ?? 'acceso'})` }));
  return (
    <DevicesView
      communityId={communityId}
      devices={devices}
      tags={tags}
      posts={postOptions}
      sectors={sectors.filter((s) => !s.retiredAt).map((s) => ({ id: s.id, label: s.name }))}
      canManage={canManage}
      canTags={canTags}
    />
  );
}
