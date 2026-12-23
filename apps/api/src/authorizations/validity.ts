/**
 * Vigencia de una autorización: una sola función decide si vale en un instante dado, para que el
 * puesto, el portal y la página del invitado digan siempre lo mismo.
 *
 * Las fechas y los horarios de una autorización son de Argentina.
 */

export const TIME_ZONE = 'America/Argentina/Buenos_Aires';

export interface AuthorizationRules {
  kind: 'single' | 'range' | 'permanent';
  /** AAAA-MM-DD */
  validFrom: string;
  validUntil: string | null;
  /** Días en que vale una permanente: 1 es lunes y 7 es domingo. */
  weekdays: number[] | null;
  /** HH:MM */
  timeFrom: string | null;
  timeUntil: string | null;
  maxUses: number | null;
  revoked: boolean;
}

/**
 * - valid: se puede entrar ahora.
 * - upcoming: todavía no empezó.
 * - out_of_schedule: permanente en fecha, pero fuera de sus días u horario.
 * - expired, used, revoked: ya no vale más.
 */
export type AuthorizationState = 'valid' | 'upcoming' | 'out_of_schedule' | 'expired' | 'used' | 'revoked';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const localParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** La hora de reloj en Argentina de un instante, como si fuera UTC: sirve para comparar con fechas locales. */
function wallClock(instant: Date): number {
  const p: Record<string, number> = {};
  for (const part of localParts.formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** Comienzo de un día AAAA-MM-DD en la misma escala que `wallClock`. */
function dayStart(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

/** Instante real en el que el reloj de Argentina marca `wall`. */
function instantOf(wall: number): Date {
  const offset = wallClock(new Date(wall)) - wall;
  return new Date(wall - offset);
}

const minutesOf = (time: string): number => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};

/** Día de la semana de un reloj local: 1 es lunes y 7 es domingo. */
const weekdayOf = (wall: number): number => ((new Date(wall).getUTCDay() + 6) % 7) + 1;

/** Margen de un delivery o servicio anunciado por horas, antes y después de su franja. */
export const HOURLY_MARGIN_MINUTES = 30;

/**
 * Desde y hasta cuándo puede valer, en reloj local. Las permanentes no llevan margen. Una de un
 * día con franja horaria (delivery o servicio por horas) vale la franja con media hora de cada lado;
 * si la hora de fin es menor, termina al día siguiente.
 */
function window(rules: AuthorizationRules, marginHours: number): { from: number; until: number | null } {
  if (rules.kind === 'single' && rules.timeFrom && rules.timeUntil) {
    const start = dayStart(rules.validFrom) + minutesOf(rules.timeFrom) * 60_000;
    let end = dayStart(rules.validFrom) + minutesOf(rules.timeUntil) * 60_000;
    if (end <= start) end += DAY;
    const margin = HOURLY_MARGIN_MINUTES * 60_000;
    return { from: start - margin, until: end + margin };
  }
  const margin = rules.kind === 'permanent' ? 0 : marginHours * HOUR;
  return {
    from: dayStart(rules.validFrom) - margin,
    until: rules.validUntil === null ? null : dayStart(rules.validUntil) + DAY + margin,
  };
}

function inSchedule(rules: AuthorizationRules, wall: number): boolean {
  const days = rules.weekdays ?? [];
  const from = minutesOf(rules.timeFrom ?? '00:00');
  const until = minutesOf(rules.timeUntil ?? '23:59');
  const minute = Math.floor((wall % DAY) / 60_000);
  const today = weekdayOf(wall);
  // La hora de fin está incluida: "hasta las 17:00" deja entrar a las 17:00.
  if (from <= until) return days.includes(today) && minute >= from && minute <= until;
  // Horario que cruza la medianoche: la madrugada pertenece al turno que empezó el día anterior.
  const yesterday = weekdayOf(wall - DAY);
  return (days.includes(today) && minute >= from) || (days.includes(yesterday) && minute <= until);
}

/**
 * Estado de la autorización en `now`. `uses` es la cantidad de ingresos vigentes que ya permitió
 * y `marginHours` el margen del barrio antes y después de una invitación con fecha.
 */
export function authorizationState(
  rules: AuthorizationRules,
  uses: number,
  now: Date,
  marginHours: number,
): AuthorizationState {
  if (rules.revoked) return 'revoked';
  if (rules.maxUses !== null && uses >= rules.maxUses) return 'used';
  const wall = wallClock(now);
  const { from, until } = window(rules, marginHours);
  if (wall < from) return 'upcoming';
  if (until !== null && wall >= until) return 'expired';
  if (rules.kind === 'permanent' && !inSchedule(rules, wall)) return 'out_of_schedule';
  return 'valid';
}

/** Instante a partir del cual ya no vale más, o null si no tiene fecha de fin. */
export function authorizationExpiry(rules: AuthorizationRules, marginHours: number): Date | null {
  const { until } = window(rules, marginHours);
  return until === null ? null : instantOf(until);
}

/** Fecha de hoy en Argentina, como AAAA-MM-DD. */
export function localToday(now: Date = new Date()): string {
  return new Date(wallClock(now)).toISOString().slice(0, 10);
}

/** Suma días a una fecha AAAA-MM-DD. */
export function addDays(date: string, days: number): string {
  return new Date(dayStart(date) + days * DAY).toISOString().slice(0, 10);
}

/** Cantidad de días entre dos fechas AAAA-MM-DD, contando las dos puntas. */
export function daysInclusive(from: string, until: string): number {
  return Math.round((dayStart(until) - dayStart(from)) / DAY) + 1;
}
