import { z } from 'zod';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import { Tx } from '../db/database';

/** Sin fechas, un reporte trae los últimos días, contando hoy. */
export const DEFAULT_DAYS = 7;
export const MAX_SPAN_DAYS = 366;

const isDay = (value: string) => {
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
};
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD')
  .refine(isDay, 'Esa fecha no existe');

/** Un filtro que llega vacío es un filtro sin usar. */
export const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema.optional());

/** Las dos fechas del período, para sumar al resto de los filtros de un reporte. */
export const periodFields = { from: optional(day), to: optional(day) };

/** Las reglas del período: las dos fechas o ninguna, en orden y hasta un año. */
export function checkPeriod(q: { from?: string; to?: string }, ctx: z.RefinementCtx): void {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['to'], message });
  if ((q.from === undefined) !== (q.to === undefined)) return issue('Indicá desde y hasta');
  if (q.from === undefined || q.to === undefined) return;
  if (q.from > q.to) return issue('El período está al revés');
  if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > MAX_SPAN_DAYS)
    issue('El período puede abarcar hasta un año');
}

/** El período pedido o, sin fechas, los últimos días según el reloj de la base en hora de Argentina. */
export async function resolvePeriod(tx: Tx, from?: string, to?: string): Promise<{ from: string; to: string }> {
  if (from !== undefined && to !== undefined) return { from, to };
  const { rows } = await tx.query<{ from: string; to: string }>(
    `select to_char(${TODAY} - ${DEFAULT_DAYS - 1}, 'YYYY-MM-DD') as "from", to_char(${TODAY}, 'YYYY-MM-DD') as "to"`,
  );
  return rows[0];
}

/** Condición SQL: `column` (un timestamptz) cae dentro de los días del período, en hora de Argentina. */
export const inPeriod = (column: string, from: string, to: string) =>
  `${column} >= (${from}::date::timestamp at time zone '${TIME_ZONE}')
   and ${column} < ((${to}::date + 1)::timestamp at time zone '${TIME_ZONE}')`;

/** Día y hora como en las planillas: 05/04/2021 y 10:00, en hora de Argentina. */
const dateFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const timeFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const part = (format: Intl.DateTimeFormat, at: Date, type: string) =>
  format.formatToParts(at).find((p) => p.type === type)?.value ?? '';
export const csvDate = (at: Date) =>
  `${part(dateFormat, at, 'day')}/${part(dateFormat, at, 'month')}/${part(dateFormat, at, 'year')}`;
export const csvTime = (at: Date) => `${part(timeFormat, at, 'hour')}:${part(timeFormat, at, 'minute')}`;
/** Un día AAAA-MM-DD escrito como en la planilla. */
export const csvDay = (value: string) => `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
