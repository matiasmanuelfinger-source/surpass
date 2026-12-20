import { PATROL_SLOT_LABEL, PATROL_SLOT_TAG, formatTime } from '@/lib/labels';
import type { PatrolSlot } from '@/lib/types';

/** Las rondas programadas de hoy, en orden, con quién la hizo o si no se hizo. */
export function ScheduleList({ slots, title }: { slots: PatrolSlot[]; title: string }) {
  if (slots.length === 0) return null;
  return (
    <section className="seccion" aria-labelledby="rondas-hoy">
      <h2 id="rondas-hoy">{title}</h2>
      <ul className="adentro">
        {slots.map((slot) => (
          <li key={`${slot.routeId}-${slot.time}`} className={slot.state === 'missed' ? 'excedido' : undefined}>
            <div>
              <strong>
                {slot.time} · {slot.routeName}
              </strong>
              {slot.patrol && (
                <span className="apagado">
                  {slot.patrol.guardName}, empezó a las {formatTime(slot.patrol.startedAt)}
                  {slot.patrol.endedAt && ` y terminó a las ${formatTime(slot.patrol.endedAt)}`}
                </span>
              )}
            </div>
            <span className={`etiqueta ${PATROL_SLOT_TAG[slot.state]}`}>{PATROL_SLOT_LABEL[slot.state]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
