/** Una ronda cuenta para un horario si empezó desde estos minutos antes… */
export const SLOT_EARLY_MINUTES = 15;
/** …hasta estos después. Pasado eso sin ronda, la de ese horario no se hizo. */
export const SLOT_LATE_MINUTES = 30;

const MINUTE = 60_000;

/** Un recorrido con sus días (1 lunes … 7 domingo) y horarios de salida (HH:MM, hora de Argentina). */
export interface ScheduledRoute {
  id: string;
  name: string;
  weekdays: number[];
  times: string[];
}

/** Una ronda que empezó ese día. */
export interface DayPatrol {
  id: string;
  routeId: string;
  guardName: string;
  startedAt: Date;
  endedAt: Date | null;
}

/** `upcoming`: falta; `due`: le toca ahora; `missed`: no se hizo; `in_progress` y `done`: alguien la empezó. */
export type SlotState = 'upcoming' | 'due' | 'missed' | 'in_progress' | 'done';

export interface ScheduleSlot {
  routeId: string;
  routeName: string;
  time: string;
  state: SlotState;
  patrol: { id: string; guardName: string; startedAt: Date; endedAt: Date | null } | null;
}

/**
 * Las rondas programadas de un día y cómo van. Argentina no tiene horario de verano: el día se
 * arma con -03:00. Cada ronda cubre un solo horario, el primero que le queda en ventana.
 */
export function slotsOfDay(
  routes: ScheduledRoute[],
  patrols: DayPatrol[],
  day: { date: string; weekday: number },
  now: Date,
): ScheduleSlot[] {
  const slots = routes
    .filter((r) => r.weekdays.includes(day.weekday))
    .flatMap((r) => r.times.map((time) => ({ route: r, time, at: new Date(`${day.date}T${time}:00-03:00`) })))
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.route.name.localeCompare(b.route.name, 'es'));
  const used = new Set<string>();
  return slots.map(({ route, time, at }) => {
    const from = at.getTime() - SLOT_EARLY_MINUTES * MINUTE;
    const until = at.getTime() + SLOT_LATE_MINUTES * MINUTE;
    const covering = patrols
      .filter((p) => p.routeId === route.id && !used.has(p.id))
      .filter((p) => p.startedAt.getTime() >= from && p.startedAt.getTime() <= until)
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())[0];
    if (covering) {
      used.add(covering.id);
      const { id, guardName, startedAt, endedAt } = covering;
      return {
        routeId: route.id,
        routeName: route.name,
        time,
        state: endedAt ? 'done' : 'in_progress',
        patrol: { id, guardName, startedAt, endedAt },
      };
    }
    const state: SlotState = now.getTime() < from ? 'upcoming' : now.getTime() <= until ? 'due' : 'missed';
    return { routeId: route.id, routeName: route.name, time, state, patrol: null };
  });
}
