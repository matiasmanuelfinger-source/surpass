import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PrintButton } from '@/components/print-button';
import { POLL_KIND_LABEL, POLL_WEIGHTING_LABEL, can, formatDayTime, formatWeight } from '@/lib/labels';
import { countsText, majorityRule, majorityText, optionText, participationText, quorumText, weightUnit } from '@/lib/polls';
import type { PollMinutes } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Acta de la votación' };

/**
 * El acta de una votación cerrada, para imprimir y firmar: la pregunta, cómo se votó, el quórum,
 * el resultado y qué UF votaron (nunca qué votó cada una). La API la arma y deja constancia.
 */
export default async function PollMinutesPage({
  params,
}: {
  params: Promise<{ communityId: string; pollId: string }>;
}) {
  const { communityId, pollId } = await params;
  const community = await getCommunity(communityId);
  if (!can.managePolls(community.actions)) notFound();
  // Una votación abierta todavía no tiene acta: la API responde 409 y acá no hay nada que mostrar.
  const minutes = await apiGet<PollMinutes>(`/communities/${communityId}/polls/${pollId}/minutes`).catch(
    (error: unknown) => {
      if (error instanceof Error && error.message.startsWith('La API respondió 409')) notFound();
      throw error;
    },
  );
  const { poll, votedLots } = minutes;
  const winner = poll.options.find((o) => o.id === poll.winnerOptionId);
  const quorum = quorumText(poll);

  return (
    <>
      <div className="no-imprimir">
        <Link className="miga" href={`/b/${communityId}/votaciones`}>
          Volver a votaciones
        </Link>
      </div>
      <div className="encabezado no-imprimir">
        <div>
          <h1>Acta de la votación</h1>
          <p>Imprimila o guardala como PDF desde el navegador. Abrirla queda en la auditoría.</p>
        </div>
        <PrintButton />
      </div>

      <article className="ficha acta-votacion" aria-label="Acta">
        <header>
          <p className="apagado">{community.name}</p>
          <h2>Acta de votación: {poll.title}</h2>
        </header>
        {poll.description && <p className="acta-texto">{poll.description}</p>}
        <dl className="acta-datos">
          <div>
            <dt>Cómo se votó</dt>
            <dd>{POLL_KIND_LABEL[poll.kind]}</dd>
          </div>
          {poll.kind === 'per_unit' && (
            <div>
              <dt>Cuánto contó cada voto</dt>
              <dd>{POLL_WEIGHTING_LABEL[poll.weighting]}</dd>
            </div>
          )}
          <div>
            <dt>Publicada</dt>
            <dd>
              {formatDayTime(poll.createdAt)} por {poll.createdByName}
            </dd>
          </div>
          <div>
            <dt>Cerró</dt>
            <dd>
              {formatDayTime(poll.closedAt ?? poll.closesAt)}
              {poll.closedByName ? `, antes de la fecha, por ${poll.closedByName}` : ''}
            </dd>
          </div>
          {poll.kind === 'per_unit' && poll.eligibleUnits !== null && (
            <div>
              <dt>UF habilitadas al publicar</dt>
              <dd>
                {poll.eligibleUnits}
                {poll.weighting !== 'unit' && poll.eligibleShare !== null
                  ? `, con ${formatWeight(poll.eligibleShare)} ${weightUnit(poll)}`
                  : ''}
              </dd>
            </div>
          )}
          <div>
            <dt>Quórum pedido</dt>
            <dd>{poll.quorumPercent === null ? 'Sin quórum' : `${formatWeight(poll.quorumPercent)} %`}</dd>
          </div>
          <div>
            <dt>Mayoría para ganar</dt>
            <dd>{majorityRule(poll) ?? 'La opción más votada'}</dd>
          </div>
        </dl>

        <section aria-label="Resultado">
          <h3>Resultado</h3>
          <p>{participationText(poll)}.</p>
          {quorum && <p>{quorum}</p>}
          {majorityText(poll) && <p>{majorityText(poll)}</p>}
          {countsText(poll) && <p>{countsText(poll)}</p>}
          <table className="tabla">
            <thead>
              <tr>
                <th>Opción</th>
                <th>Votos</th>
              </tr>
            </thead>
            <tbody>
              {(poll.results ?? []).map((r) => (
                <tr key={r.optionId}>
                  <td>{r.label}</td>
                  <td>{optionText(poll, r.votes, r.weight)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <strong>
              {winner
                ? `Ganó «${winner.label}».`
                : poll.quorumReached === false || poll.majorityReached === false || poll.countsAgree === false
                  ? 'No gana ninguna opción.'
                  : 'No gana ninguna opción: hubo empate o no votó nadie.'}
            </strong>
          </p>
        </section>

        {poll.kind === 'per_unit' && (
          <section aria-label="UF que votaron">
            <h3>UF que votaron</h3>
            <p>{votedLots.length === 0 ? 'Ninguna.' : votedLots.map((code) => `UF ${code}`).join(', ')}</p>
            <p className="apagado">El voto es secreto: el acta dice qué UF votaron, no qué votó cada una.</p>
          </section>
        )}

        <footer className="acta-firmas">
          <p className="apagado">Acta generada por SurPass el {formatDayTime(minutes.generatedAt)}.</p>
          <div>
            <span>Firma de la administración</span>
            <span>Aclaración</span>
          </div>
        </footer>
      </article>
    </>
  );
}
