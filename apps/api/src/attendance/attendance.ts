/** Minutos de gracia: llegar o irse dentro de este margen no cuenta como tarde ni como antes. */
export const TOLERANCE_MINUTES = 10;

const MINUTE = 60_000;

export interface PlannedSlot {
  startsAt: Date;
  endsAt: Date;
}

export interface WorkedShift {
  startedAt: Date;
  endedAt: Date | null;
}

/** `on_leave`: no vino porque tenía franco o licencia ese día (lo decide el cuadrante, no esta cuenta). */
export type SlotStatus = 'upcoming' | 'absent' | 'present' | 'on_leave';

export interface SlotAttendance {
  status: SlotStatus;
  late: boolean;
  lateMinutes: number;
  leftEarly: boolean;
  onDuty: boolean;
  arrivedAt: Date | null;
  leftAt: Date | null;
  workedMinutes: number;
}

/** ¿Este turno real cae dentro del previsto? Basta con que se pisen. */
export function overlaps(slot: PlannedSlot, shift: WorkedShift, now: Date): boolean {
  return shift.startedAt < slot.endsAt && (shift.endedAt ?? now) > slot.startsAt;
}

/**
 * Los minutos de un turno real que le tocan a este turno previsto. Si el mismo turno real pisa
 * también otro turno previsto de la persona, se parte donde se tocan: lo de antes del turno es del
 * anterior y lo de después del siguiente es del siguiente, así nada se cuenta dos veces. Un hueco
 * entre los dos va al primero, como quedarse de más.
 */
function minutesFor(slot: PlannedSlot, shift: WorkedShift, others: PlannedSlot[], now: Date): number {
  let from = shift.startedAt.getTime();
  let until = (shift.endedAt ?? now).getTime();
  const touched = others.filter((o) => overlaps(o, shift, now));
  if (touched.some((o) => o.endsAt.getTime() <= slot.startsAt.getTime())) from = Math.max(from, slot.startsAt.getTime());
  const next = touched
    .filter((o) => o.startsAt.getTime() >= slot.endsAt.getTime())
    .reduce<number | null>((min, o) => (min === null ? o.startsAt.getTime() : Math.min(min, o.startsAt.getTime())), null);
  if (next !== null) until = Math.min(until, next);
  return Math.max(0, Math.round((until - from) / MINUTE));
}

/**
 * Cómo se cumplió un turno previsto, con los turnos reales de esa persona que lo pisan: llegó con
 * el primero y se fue con el último. Sin ninguno, falta; salvo que todavía no haya empezado.
 * `others` son los demás turnos previstos de la persona, para no contar dos veces las horas de un
 * turno real que cubre dos seguidos.
 */
export function attendanceOf(
  slot: PlannedSlot,
  shifts: WorkedShift[],
  now: Date,
  others: PlannedSlot[] = [],
): SlotAttendance {
  const mine = shifts
    .filter((s) => overlaps(slot, s, now))
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  if (mine.length === 0) {
    const started = now.getTime() >= slot.startsAt.getTime() + TOLERANCE_MINUTES * MINUTE;
    return {
      status: started ? 'absent' : 'upcoming',
      late: false,
      lateMinutes: 0,
      leftEarly: false,
      onDuty: false,
      arrivedAt: null,
      leftAt: null,
      workedMinutes: 0,
    };
  }
  const arrivedAt = mine[0].startedAt;
  const onDuty = mine.some((s) => s.endedAt === null);
  const leftAt = onDuty ? null : new Date(Math.max(...mine.map((s) => (s.endedAt as Date).getTime())));
  const lateBy = Math.round((arrivedAt.getTime() - slot.startsAt.getTime()) / MINUTE);
  const late = lateBy > TOLERANCE_MINUTES;
  const workedMinutes = mine.reduce((sum, s) => sum + minutesFor(slot, s, others, now), 0);
  return {
    status: 'present',
    late,
    lateMinutes: late ? lateBy : 0,
    leftEarly: leftAt !== null && leftAt.getTime() < slot.endsAt.getTime() - TOLERANCE_MINUTES * MINUTE,
    onDuty,
    arrivedAt,
    leftAt,
    workedMinutes,
  };
}

/** El estado como se lee en la planilla. */
export function attendanceText(a: SlotAttendance): string {
  if (a.status === 'upcoming') return 'Por venir';
  if (a.status === 'absent') return 'Faltó';
  if (a.status === 'on_leave') return 'Con licencia';
  const parts = [a.late ? `Llegó tarde (${a.lateMinutes} min)` : null, a.leftEarly ? 'se fue antes' : null].filter(
    Boolean,
  );
  if (parts.length === 0) return a.onDuty ? 'En el puesto' : 'Presente';
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** 460 minutos se leen 7:40. */
export function hoursText(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
