import { MAJORITY_BASE_LABEL, POLL_MAJORITY_LABEL, formatWeight, shareOfVotes, voteShare } from './labels';
import type { Poll } from './types';

// Cómo se dice el resultado de una votación, en la tarjeta y en el acta. Las cuentas (quórum,
// ganadora) las hace la API; acá solo se ponen en palabras.

/** Cómo se nombra lo que pesa cada voto: «m²» por superficie, «de coeficiente» si no. */
export function weightUnit(poll: Pick<Poll, 'weighting'>): string {
  return poll.weighting === 'area' ? 'm²' : 'de coeficiente';
}

/** Cuántos votaron, contra cuántas UF (y cuánto coeficiente) estaban habilitadas. */
export function participationText(poll: Poll): string {
  const total = poll.votes ?? 0;
  const who = poll.kind === 'per_unit' ? 'UF' : total === 1 ? 'residente' : 'residentes';
  let text = `${total === 1 ? 'Votó' : 'Votaron'} ${total} ${who}`;
  if (poll.kind === 'per_unit' && poll.eligibleUnits !== null) text += ` de ${poll.eligibleUnits} habilitadas`;
  if (poll.weighting !== 'unit' && poll.eligibleShare !== null) {
    text += `, ${formatWeight(poll.participation?.share ?? 0)} de ${formatWeight(poll.eligibleShare)} ${weightUnit(poll)}`;
  }
  return text;
}

/** Si se llegó al quórum, en palabras. Nulo si la votación no pide quórum. */
export function quorumText(poll: Poll): string | null {
  if (poll.quorumReached === null) return null;
  if (poll.quorumReached) return 'Se llegó al quórum.';
  return poll.status === 'open'
    ? 'Todavía no se llegó al quórum.'
    : 'No se llegó al quórum: el resultado no vale y no gana ninguna opción.';
}

/** Cómo le fue a una opción: votos, y coeficiente si se vota por coeficiente. */
export function optionText(poll: Poll, votes: number, weight: number | null): string {
  if (poll.weighting === 'both') {
    return `${voteShare(votes, poll.votes ?? 0)} · ${shareOfVotes(weight ?? 0, poll.participation?.share ?? 0)}`;
  }
  if (poll.weighting === 'share' || poll.weighting === 'area') {
    return `${votes} ${votes === 1 ? 'voto' : 'votos'} · ${shareOfVotes(weight ?? 0, poll.participation?.share ?? 0, weightUnit(poll))}`;
  }
  return voteShare(votes, poll.votes ?? 0);
}

/** La mayoría que se pide para ganar, en palabras: «Dos tercios de los votos emitidos». Nulo sin mayoría especial. */
export function majorityRule(poll: Poll): string | null {
  if (poll.majority === 'plurality') return null;
  if (poll.majority === 'unanimous') {
    return poll.majorityBase === 'eligible' ? 'Unanimidad de todas las UF habilitadas' : 'Unanimidad de los votos emitidos';
  }
  return `${POLL_MAJORITY_LABEL[poll.majority]} ${MAJORITY_BASE_LABEL[poll.majorityBase]}${
    poll.weighting === 'share'
      ? ' (por coeficiente)'
      : poll.weighting === 'both'
        ? ' (por UF y por coeficiente)'
        : poll.weighting === 'area'
          ? ' (por superficie)'
          : ''
  }`;
}

/** Con doble exigencia, si no ganó la misma opción por UF y por coeficiente (o hubo empate en una). Nulo en otro caso. */
export function countsText(poll: Poll): string | null {
  return poll.countsAgree === false ? 'Por UF y por coeficiente no ganó la misma opción: no gana ninguna.' : null;
}

/** Si la más votada juntó la mayoría pedida, en palabras. Nulo sin mayoría especial o abierta. */
export function majorityText(poll: Poll): string | null {
  if (poll.majorityReached === null) return null;
  const full = majorityRule(poll) ?? '';
  const rule = full.charAt(0).toLocaleLowerCase('es') + full.slice(1);
  return poll.majorityReached
    ? `La opción ganadora juntó ${rule}.`
    : `Ninguna opción juntó ${rule}: no gana ninguna.`;
}
