import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Infraction } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { InfractionCard } from '../infraction-card';
import { DecisionForm } from './decision-form';

export const metadata: Metadata = { title: 'Acta de infracción' };

/** Un acta con su descargo y, para la administración, el lugar para resolverla. */
export default async function InfractionPage({
  params,
}: {
  params: Promise<{ communityId: string; infractionId: string }>;
}) {
  const { communityId, infractionId } = await params;
  const community = await getCommunity(communityId);
  if (!can.infractions(community.actions)) notFound();
  const infraction = await apiGet<Infraction>(`/communities/${communityId}/infractions/${infractionId}`);
  const open = infraction.decision === null;
  return (
    <>
      <Link className="miga" href={`/b/${communityId}/infracciones`}>
        Volver a Infracciones
      </Link>
      <div className="encabezado">
        <div>
          <h1>Acta de infracción</h1>
          <p>
            {open
              ? infraction.appeal
                ? 'La UF ya mandó su descargo. Leelo antes de resolver.'
                : 'La UF todavía no mandó descargo. Podés resolverla igual.'
              : 'Esta acta ya está resuelta: no se modifica.'}
          </p>
        </div>
      </div>
      <InfractionCard communityId={communityId} infraction={infraction}>
        {open && can.decideInfractions(community.actions) && (
          <DecisionForm
            communityId={communityId}
            infractionId={infraction.id}
            priorCount={infraction.priorCount ?? 0}
            suggestedFine={infraction.suggestedFine ?? null}
          />
        )}
      </InfractionCard>
    </>
  );
}
