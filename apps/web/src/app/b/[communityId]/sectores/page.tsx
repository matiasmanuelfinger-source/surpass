import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { LotListItem, Sector, SectorBlock, SectorRead } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { SectorsView } from './sectors-view';

export const metadata: Metadata = { title: 'Sectores' };

export default async function SectorsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.sectors(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const canBlock = can.blockSectors(community.actions);
  const [sectors, lots] = await Promise.all([
    apiGet<Sector[]>(`${base}/sectors`),
    // Las UF hacen falta para bloquear a una persona o a toda una UF en un sector.
    canBlock ? apiGet<LotListItem[]>(`${base}/lots`) : Promise.resolve([] as LotListItem[]),
  ]);
  // Bloqueos y últimas lecturas de cada sector: son pocos sectores por barrio.
  const details = await Promise.all(
    sectors.map(async (s) => {
      const [blocks, reads] = await Promise.all([
        apiGet<SectorBlock[]>(`${base}/sectors/${s.id}/blocks`),
        apiGet<SectorRead[]>(`${base}/sectors/${s.id}/reads`),
      ]);
      return { sector: s, blocks, reads: reads.slice(0, 10) };
    }),
  );
  return (
    <SectorsView
      communityId={communityId}
      sectors={details}
      lots={lots.filter((l) => !l.retiredAt).map((l) => ({ id: l.id, code: l.code }))}
      canManage={can.manageSectors(community.actions)}
      canBlock={canBlock}
    />
  );
}
