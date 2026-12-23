import { REQUEST_CATEGORIES } from './request-categories';

/**
 * Plazos de respuesta de los pedidos y reclamos: en cuántas horas hay que contestar por primera
 * vez cada tipo. Viven en `communities.settings.requestDeadlines`; un tipo sin plazo no tiene.
 */
export type RequestCategory = (typeof REQUEST_CATEGORIES)[number];
export type ResponseDeadlines = Record<RequestCategory, number | null>;

/** El plazo más largo: 30 días. */
export const MAX_DEADLINE_HOURS = 720;

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const validHours = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_DEADLINE_HOURS ? value : null;

export function responseDeadlinesOf(settings: unknown): ResponseDeadlines {
  const stored = asObject(asObject(settings).requestDeadlines);
  return Object.fromEntries(REQUEST_CATEGORIES.map((c) => [c, validHours(stored[c])])) as ResponseDeadlines;
}

export function withResponseDeadlines(settings: unknown, deadlines: ResponseDeadlines): Record<string, unknown> {
  return { ...asObject(settings), requestDeadlines: deadlines };
}

/**
 * Para el select de un pedido con alias `r`: hasta cuándo hay que contestarlo (nulo si su tipo no
 * tiene plazo) y cuándo contestó por primera vez quien lo atiende.
 */
export const DUE_AT_SQL = `(select r.created_at + make_interval(hours => (c.settings -> 'requestDeadlines' ->> r.category)::int)
    from communities c
   where c.id = r.community_id and jsonb_typeof(c.settings -> 'requestDeadlines' -> r.category) = 'number')`;
export const ANSWERED_AT_SQL = `(select min(u.created_at) from request_updates u where u.request_id = r.id and u.from_staff)`;
