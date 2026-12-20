import { formatWeight, shareOfVotes, voteShare } from './labels';
import type { Poll } from './types';

// Cómo se dice el resultado de una votación, en la tarjeta y en el acta. Las cuentas (quórum,
// ganadora) las hace la API; acá solo se ponen en palabras.

/** Cuántos votaron, contra cuántas UF (y cuánto coeficiente) estaban habilitadas. */
export function participationText(poll: Poll): string {
  const total = poll.votes ?? 0;
  const who = poll.kind === 'per_unit' ? 'UF' : total === 1 ? 'residente' : 'residentes';
  let text = `${total === 1 ? 'Votó' : 'Votaron'} ${total} ${who}`;
  if (poll.kind === 'per_unit' && poll.eligibleUnits !== null) text += ` de ${poll.eligibleUnits} habilitadas`;
  if (poll.weighting === 'share' && poll.eligibleShare !== null) {
    text += `, ${formatWeight(poll.participation?.share ?? 0)} de ${formatWeight(poll.eligibleShare)} de coeficiente`;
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
  if (poll.weighting === 'share') {
    return `${votes} ${votes === 1 ? 'voto' : 'votos'} · ${shareOfVotes(weight ?? 0, poll.participation?.share ?? 0)}`;
  }
  return voteShare(votes, poll.votes ?? 0);
}
