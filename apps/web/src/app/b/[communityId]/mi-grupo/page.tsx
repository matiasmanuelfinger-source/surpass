import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { HouseholdMember, Portal } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { HouseholdView } from './household-view';

export const metadata: Metadata = { title: 'Mi grupo familiar' };

/** Portal: el titular de la UF carga a su familia y al personal de la casa. */
export default async function HouseholdPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ lote?: string }>;
}) {
  const { communityId } = await params;
  const { lote } = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.manageHousehold(community.actions)) notFound();
  const portal = await apiGet<Portal>(`/communities/${communityId}/portal`);
  const lots = portal.lots.filter((l) => l.canManageHousehold);
  const lot = lots.find((l) => l.lotId === lote) ?? lots[0];
  if (!lot) {
    return (
      <>
        <div className="encabezado">
          <h1>Mi grupo familiar</h1>
        </div>
        <div className="vacio">
          <strong>Hoy no figurás como titular de una UF</strong>
          El grupo familiar lo arma el propietario o, mientras la UF está alquilada, el inquilino. Si tu UF está
          alquilada, vas a poder armar tu grupo cuando termine el contrato.
        </div>
      </>
    );
  }
  const { members } = await apiGet<{ members: HouseholdMember[] }>(
    `/communities/${communityId}/lots/${lot.lotId}/household`,
  );
  return (
    <HouseholdView
      key={lot.lotId}
      communityId={communityId}
      communityName={community.name}
      lots={lots}
      lot={lot}
      members={members}
    />
  );
}
