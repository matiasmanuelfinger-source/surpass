'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { POLL_KIND_LABEL, POLL_WEIGHTING_LABEL, formatDayTime, formatWeight } from '@/lib/labels';
import { countsText, majorityRule, majorityText, optionText, participationText, quorumText } from '@/lib/polls';
import type { Poll } from '@/lib/types';

/** La pregunta con sus datos y, si se puede ver, el resultado con una barra por opción. */
export function PollCard({ poll, children }: { poll: Poll; children?: React.ReactNode }) {
  const open = poll.status === 'open';
  return (
    <article className="ficha votacion" aria-label={poll.title}>
      <div className="obra-cabeza">
        <h3>{poll.title}</h3>
        <span className={`etiqueta ${open ? 'verde' : ''}`}>{open ? 'Abierta' : 'Cerrada'}</span>
      </div>
      <dl className="acta-datos">
        <div>
          <dt>Cómo se vota</dt>
          <dd>{POLL_KIND_LABEL[poll.kind]}</dd>
        </div>
        {poll.weighting !== 'unit' && (
          <div>
            <dt>Cada voto cuenta</dt>
            <dd>{POLL_WEIGHTING_LABEL[poll.weighting]}</dd>
          </div>
        )}
        {poll.quorumPercent !== null && (
          <div>
            <dt>Quórum</dt>
            <dd>
              {formatWeight(poll.quorumPercent)} %{' '}
              {poll.weighting === 'share'
                ? 'del coeficiente'
                : poll.weighting === 'area'
                  ? 'de la superficie'
                  : poll.weighting === 'both'
                  ? `de las ${poll.eligibleUnits ?? 0} UF habilitadas y del coeficiente`
                  : `de las ${poll.eligibleUnits ?? 0} UF habilitadas`}
            </dd>
          </div>
        )}
        {majorityRule(poll) && (
          <div>
            <dt>Para ganar</dt>
            <dd>{majorityRule(poll)}</dd>
          </div>
        )}
        <div>
          <dt>{open ? 'Cierra' : 'Cerró'}</dt>
          <dd>{formatDayTime(open ? poll.closesAt : (poll.closedAt ?? poll.closesAt))}</dd>
        </div>
        <div>
          <dt>Publicó</dt>
          <dd>{poll.createdByName}</dd>
        </div>
        {poll.closedByName && (
          <div>
            <dt>La cerró antes</dt>
            <dd>{poll.closedByName}</dd>
          </div>
        )}
      </dl>
      {poll.description && <p className="acta-texto">{poll.description}</p>}
      {poll.results && <Results poll={poll} />}
      {children}
    </article>
  );
}

function Results({ poll }: { poll: Poll }) {
  const results = poll.results ?? [];
  const byShare = poll.weighting === 'share' || poll.weighting === 'area';
  const total = byShare ? (poll.participation?.share ?? 0) : (poll.votes ?? 0);
  const leader = poll.winnerOptionId;
  const quorum = quorumText(poll);
  const majority = majorityText(poll);
  const counts = countsText(poll);
  return (
    <section className="votacion-resultado" aria-label="Resultado">
      <p className="apagado">
        {participationText(poll)}
        {poll.status === 'open' ? ' hasta ahora. Los vecinos ven el resultado al cerrar.' : '.'}
      </p>
      {quorum && (
        <p className={poll.quorumReached ? 'apagado' : 'aviso'} role="note">
          {quorum}
        </p>
      )}
      {majority && (
        <p className={poll.majorityReached ? 'apagado' : 'aviso'} role="note">
          {majority}
        </p>
      )}
      {counts && (
        <p className="aviso" role="note">
          {counts}
        </p>
      )}
      <ul>
        {results.map((r) => (
          <li key={r.optionId} className={r.optionId === leader ? 'gana' : undefined}>
            <span className="votacion-opcion">
              {r.label}
              {r.optionId === leader && <span className="etiqueta dorada">Ganó</span>}
            </span>
            <span className="votacion-barra" aria-hidden="true">
              <span style={{ width: total === 0 ? 0 : `${((byShare ? (r.weight ?? 0) : r.votes) / total) * 100}%` }} />
            </span>
            <span className="votacion-votos">{optionText(poll, r.votes, r.weight)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** El voto del vecino: una opción, y en una votación por UF, por cuál de sus UF vota. */
export function VoteForm({ communityId, poll }: { communityId: string; poll: Poll }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [done, setDone] = useState<string | null>(null);
  const pending = poll.kind === 'per_unit' ? (poll.myLots ?? []).filter((l) => !l.voted) : [];
  const votedLots = poll.kind === 'per_unit' ? (poll.myLots ?? []).filter((l) => l.voted) : [];
  const resultsWhen = `El resultado se ve al cerrar, el ${formatDayTime(poll.closesAt)}.`;

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const optionId = String(data.get('optionId') ?? '');
    const lotId = String(data.get('lotId') ?? '');
    void form.run(async () => {
      await api('POST', `/communities/${communityId}/polls/${poll.id}/votes`, {
        optionId,
        ...(poll.kind === 'per_unit' ? { lotId } : {}),
      });
      const lot = pending.find((l) => l.lotId === lotId);
      setDone(lot ? `Votaste por la UF ${lot.code}. ${resultsWhen}` : `Votaste. ${resultsWhen}`);
      router.refresh();
    });
  }

  if (done) {
    return (
      <p className="aviso exito" role="status">
        {done}
      </p>
    );
  }
  const alreadyVoted =
    poll.kind === 'per_person'
      ? poll.voted
        ? 'Ya votaste.'
        : null
      : votedLots.length > 0
        ? `${votedLots.length === 1 ? 'La UF' : 'Las UF'} ${votedLots.map((l) => l.code).join(', ')} ya ${votedLots.length === 1 ? 'votó' : 'votaron'}.`
        : null;
  const canVote = poll.kind === 'per_person' ? !poll.voted : pending.length > 0;

  return (
    <div className="acta-parte">
      {alreadyVoted && (
        <p className="apagado">
          {alreadyVoted} {resultsWhen}
        </p>
      )}
      {poll.kind === 'per_unit' && (poll.myLots ?? []).length === 0 && (
        <p className="apagado">En una votación por UF votan los residentes de cada UF.</p>
      )}
      {canVote && (
        <form aria-labelledby={`${id}-titulo`} onSubmit={send}>
          <fieldset className="opciones">
            <legend id={`${id}-titulo`}>Tu voto</legend>
            {poll.options.map((o) => (
              <label key={o.id}>
                <input type="radio" name="optionId" value={o.id} required />
                {o.label}
              </label>
            ))}
          </fieldset>
          {pending.length > 1 ? (
            <div className="campo angosto">
              <label htmlFor={`${id}-uf`}>Votás por la UF</label>
              <select id={`${id}-uf`} name="lotId" required defaultValue={pending[0].lotId}>
                {pending.map((l) => (
                  <option key={l.lotId} value={l.lotId}>
                    UF {l.code}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            pending.length === 1 && (
              <>
                <input type="hidden" name="lotId" value={pending[0].lotId} />
                <p className="apagado">
                  Votás por la UF {pending[0].code}
                  {poll.weighting === 'share'
                    ? ': tu voto cuenta el coeficiente de expensas de la UF.'
                    : poll.weighting === 'area'
                      ? ': tu voto cuenta la superficie de la UF, en m².'
                      : poll.weighting === 'both'
                      ? ': se cuenta por UF y por coeficiente de expensas, y para ganar hay que ganar de las dos maneras.'
                      : ': vale un voto por UF.'}
                </p>
              </>
            )
          )}
          <ErrorNote message={form.error} />
          <div className="acciones">
            <button type="submit" className="boton" disabled={form.pending}>
              {form.pending ? 'Votando…' : 'Votar'}
            </button>
            <small className="apagado">El voto es secreto y no se cambia.</small>
          </div>
        </form>
      )}
    </div>
  );
}

/** Cerrar antes de la fecha: el resultado queda a la vista de los vecinos. */
export function ClosePollButton({ communityId, poll }: { communityId: string; poll: Poll }) {
  const router = useRouter();
  const form = useSubmit();
  return (
    <div className="acta-parte acciones">
      <ConfirmButton
        label="Cerrar ahora"
        confirmLabel="Sí, cerrar la votación"
        disabled={form.pending}
        onConfirm={() =>
          void form.run(async () => {
            await api('POST', `/communities/${communityId}/polls/${poll.id}/close`);
            router.refresh();
          })
        }
      />
      <ErrorNote message={form.error} />
    </div>
  );
}
