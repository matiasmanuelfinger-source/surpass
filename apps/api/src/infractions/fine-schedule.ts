import { INFRACTION_CATEGORIES } from './infraction-categories';

/**
 * El reglamento de multas del barrio: cuánto es la multa de cada tipo de infracción. Vive en
 * `communities.settings.fineSchedule`; un tipo sin monto (o con algo que no es un monto) no tiene.
 */
export type InfractionCategory = (typeof INFRACTION_CATEGORIES)[number];
export type FineSchedule = Record<InfractionCategory, number | null>;

/** El tope de una multa, el mismo que al resolver un acta. */
export const MAX_FINE = 100_000_000;

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const validAmount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_FINE ? value : null;

export function fineScheduleOf(settings: unknown): FineSchedule {
  const stored = asObject(asObject(settings).fineSchedule);
  return Object.fromEntries(INFRACTION_CATEGORIES.map((c) => [c, validAmount(stored[c])])) as FineSchedule;
}

export function withFineSchedule(settings: unknown, schedule: FineSchedule): Record<string, unknown> {
  return { ...asObject(settings), fineSchedule: schedule };
}

/**
 * Cuántas veces la misma UF ya fue sancionada (multa o apercibimiento) por el mismo tipo en el año
 * anterior al acta, para el select del acta con alias `i`.
 */
export const PRIOR_COUNT_SQL = `(select count(*)::int from infractions p
    join infraction_decisions pd on pd.infraction_id = p.id and pd.outcome in ('fined', 'warning')
   where p.lot_id = i.lot_id and p.category = i.category and p.id <> i.id
     and p.occurred_at < i.occurred_at and p.occurred_at >= i.occurred_at - interval '365 days')`;

/** La multa sugerida: el monto del reglamento por la vez que es. Sin monto, ninguna. */
export function suggestedFine(schedule: FineSchedule, category: InfractionCategory, priorCount: number): number | null {
  const amount = schedule[category];
  return amount === null ? null : Math.round(amount * (priorCount + 1) * 100) / 100;
}
