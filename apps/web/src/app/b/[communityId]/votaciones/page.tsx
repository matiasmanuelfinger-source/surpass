import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Poll } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ClosePollButton, PollCard, VoteForm } from './poll-card';
import { PollForm } from './poll-form';

export const metadata: Metadata = { title: 'Votaciones' };

/**
 * Encuestas y votaciones. La administración y su personal las publican y ven el conteo en vivo;
 * los vecinos votan desde el portal y ven el resultado al cerrar.
 */
export default async function PollsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.polls(community.actions)) notFound();
  const manage = can.managePolls(community.actions);
  const polls = await apiGet<Poll[]>(`/communities/${communityId}/polls`);
  const open = polls.filter((p) => p.status === 'open');
  const closed = polls.filter((p) => p.status === 'closed');

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Votaciones</h1>
          <p>
            {manage
              ? 'Preguntale al barrio: en una encuesta vota cada residente; en una votación, una vez por UF. Ves el conteo mientras está abierta.'
              : 'Lo que la administración le pregunta al barrio. El voto es secreto: nadie ve qué votaste. El resultado se ve al cerrar.'}
          </p>
        </div>
      </div>

      <section className="seccion" aria-labelledby="abiertas">
        <h2 id="abiertas">Abiertas</h2>
        {open.length === 0 ? (
          <div className="vacio">
            <strong>No hay votaciones abiertas</strong>
            {manage
              ? 'Publicá una con el formulario de abajo.'
              : 'Cuando la administración publique una, la vas a ver acá.'}
          </div>
        ) : (
          <div className="pila">
            {open.map((poll) => (
              <PollCard key={poll.id} poll={poll}>
                {manage && <ClosePollButton communityId={communityId} poll={poll} />}
                {!manage && <VoteForm communityId={communityId} poll={poll} />}
              </PollCard>
            ))}
          </div>
        )}
      </section>

      {closed.length > 0 && (
        <section className="seccion" aria-labelledby="cerradas">
          <h2 id="cerradas">Cerradas</h2>
          <div className="pila">
            {closed.map((poll) => (
              <PollCard key={poll.id} poll={poll}>
                {manage && (
                  <div className="acta-parte acciones">
                    <Link className="boton chico secundario" href={`/b/${communityId}/votaciones/${poll.id}/acta`}>
                      Acta para imprimir
                    </Link>
                  </div>
                )}
              </PollCard>
            ))}
          </div>
        </section>
      )}

      {manage && <PollForm communityId={communityId} />}
    </>
  );
}
