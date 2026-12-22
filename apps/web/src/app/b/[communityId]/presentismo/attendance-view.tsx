'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote, HourInput } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { ROLE_LABEL, attendanceSummary, dayOf, formatDate, formatTime, hoursText } from '@/lib/labels';
import type { AttendanceReport, DutyGuard, DutyPost, DutySlot, Role } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
/** Un turno que no se pudo copiar, con el motivo. */
type CopySkipped = { guardName: string; date: string; from: string; until: string; reason: string };
const WEEKDAY = new Intl.DateTimeFormat('es-AR', { weekday: 'long', timeZone: 'UTC' });
const dayTitle = (day: string) => {
  const name = WEEKDAY.format(new Date(`${day}T12:00:00Z`));
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${formatDate(day)}`;
};
/** Hora de llegada o salida; si fue otro día que el del turno, lo dice. */
const clockOn = (iso: string | null, day: string) => {
  if (!iso) return '';
  return dayOf(iso) === day ? formatTime(iso) : `${formatTime(iso)} (${formatDate(dayOf(iso)).slice(0, 5)})`;
};

/** Cuadrante de la guardia: cargar turnos, quitarlos y ver cómo se cumplió cada uno. */
export function AttendanceView({
  communityId,
  from,
  to,
  report,
  error,
  guards,
  posts,
  sheetHref,
}: {
  communityId: string;
  from: string;
  to: string;
  report: AttendanceReport | null;
  error: string | null;
  guards: DutyGuard[];
  posts: DutyPost[];
  sheetHref: string;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const removal = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const base = `/communities/${communityId}/duty-slots`;

  function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void form.run(async () => {
      setNotice(null);
      const made = await api<DutySlot>('POST', base, {
        userId: text(data, 'userId'),
        guardPostId: text(data, 'guardPostId') || null,
        date: text(data, 'date'),
        from: text(data, 'from'),
        until: text(data, 'until'),
      });
      setNotice(
        `Cargaste a ${made.guardName} el ${formatDate(made.date)} de ${made.from} a ${made.until}` +
          (made.guardPostName ? ` en ${made.guardPostName}.` : ', sin puesto.'),
      );
      router.refresh();
    });
  }

  const copying = useSubmit();
  const [skipped, setSkipped] = useState<CopySkipped[]>([]);
  function copyWeek(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void copying.run(async () => {
      setNotice(null);
      const weeks = Number(text(data, 'weeks'));
      const done = await api<{ created: number; skipped: CopySkipped[] }>('POST', `${base}/copy-week`, {
        from: text(data, 'from'),
        weeks,
      });
      setSkipped(done.skipped);
      setNotice(
        `${done.created === 1 ? 'Se cargó 1 turno' : `Se cargaron ${done.created} turnos`} en ${
          weeks === 1 ? 'la semana siguiente' : `las ${weeks} semanas siguientes`
        }.` + (done.skipped.length > 0 ? ` ${done.skipped.length === 1 ? 'Uno no se copió' : `${done.skipped.length} no se copiaron`}: mirá abajo por qué.` : ''),
      );
      router.refresh();
    });
  }

  function remove(slot: DutySlot) {
    void removal.run(async () => {
      setNotice(null);
      await api('POST', `${base}/${slot.id}/cancel`);
      setNotice(`Quitaste del cuadrante el turno de ${slot.guardName} del ${formatDate(slot.date)}.`);
      router.refresh();
    });
  }

  const days = new Map<string, DutySlot[]>();
  for (const slot of report?.slots ?? []) days.set(slot.date, [...(days.get(slot.date) ?? []), slot]);
  const absent = report?.slots.filter((s) => s.status === 'absent').length ?? 0;
  const late = report?.slots.filter((s) => s.late).length ?? 0;
  const worked = report?.slots.reduce((sum, s) => sum + s.workedMinutes, 0) ?? 0;

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Presentismo</h1>
          <p>Cargá el cuadrante de la guardia.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>Cada turno se compara con el que la persona abrió y cerró en el puesto: llegar o irse hasta 10 minutos fuera de hora no cuenta.</p>
          </details>
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <ErrorNote message={removal.error} />

      <form className="ficha" aria-labelledby={`${id}-nuevo`} onSubmit={add}>
        <h2 id={`${id}-nuevo`}>Cargar un turno</h2>
        {guards.length === 0 ? (
          <p className="vacio">
            Todavía no hay nadie de la guardia en este barrio. Dalos de alta en Usuarios y vuelvan acá.
          </p>
        ) : (
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-persona`}>Persona</label>
                <select id={`${id}-persona`} name="userId" required defaultValue="">
                  <option value="" disabled>
                    Elegí a quién
                  </option>
                  {guards.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.fullName} ({ROLE_LABEL[g.role as Role] ?? g.role})
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo">
                <label htmlFor={`${id}-puesto`}>Puesto</label>
                <select id={`${id}-puesto`} name="guardPostId" defaultValue="">
                  <option value="">Sin puesto (rondín)</option>
                  {posts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.gateName})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="ficha-fila">
              <div className="campo angosto">
                <label htmlFor={`${id}-dia`}>Día</label>
                <input id={`${id}-dia`} type="date" name="date" required defaultValue={from} />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-desde`}>Desde</label>
                <HourInput id={`${id}-desde`} name="from" required defaultValue="08:00" />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-hasta`}>Hasta</label>
                <HourInput id={`${id}-hasta`} name="until" required defaultValue="16:00" />
              </div>
              <div className="campo angosto al-pie">
                <button type="submit" className="boton" disabled={form.pending}>
                  {form.pending ? 'Cargando…' : 'Cargar turno'}
                </button>
              </div>
            </div>
            <p className="ayuda">Si «hasta» es antes que «desde», el turno termina al día siguiente.</p>
            <ErrorNote message={form.error} />
          </div>
        )}
      </form>

      {guards.length > 0 && (
        <form className="ficha" aria-labelledby={`${id}-copiar`} onSubmit={copyWeek}>
          <h2 id={`${id}-copiar`}>Repetir una semana</h2>
          <p className="ayuda">
            Copia los turnos de los siete días que empiezan en la fecha elegida a las semanas siguientes, con los mismos
            días, horas y puestos. Lo que ya esté cargado no se pisa.
          </p>
          <div className="ficha-fila">
            <div className="campo angosto">
              <label htmlFor={`${id}-semana`}>Semana que empieza el</label>
              <input id={`${id}-semana`} type="date" name="from" required defaultValue={from} />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-semanas`}>Copiarla a</label>
              <select id={`${id}-semanas`} name="weeks" defaultValue="1">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? 'la semana siguiente' : `las ${n} semanas siguientes`}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo angosto al-pie">
              <button type="submit" className="boton secundario" disabled={copying.pending}>
                {copying.pending ? 'Copiando…' : 'Copiar la semana'}
              </button>
            </div>
          </div>
          <ErrorNote message={copying.error} />
          {skipped.length > 0 && (
            <ul className="lista-simple" aria-label="Turnos que no se copiaron">
              {skipped.map((s, i) => (
                <li key={i}>
                  {s.guardName}, {formatDate(s.date)} de {s.from} a {s.until}: {s.reason}
                </li>
              ))}
            </ul>
          )}
        </form>
      )}

      <form className="filtros" method="get" aria-label="Elegir el período">
        <div className="campo angosto">
          <label htmlFor={`${id}-ver-desde`}>Ver desde</label>
          <input id={`${id}-ver-desde`} type="date" name="desde" defaultValue={from} required />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${id}-ver-hasta`}>Hasta</label>
          <input id={`${id}-ver-hasta`} type="date" name="hasta" defaultValue={to} required />
        </div>
        <div className="campo angosto al-pie acciones">
          <button type="submit" className="boton secundario">
            Ver esos días
          </button>
        </div>
      </form>

      {error ? (
        <p className="aviso error" role="alert">
          {error}
        </p>
      ) : !report || (report.slots.length === 0 && report.unplanned.length === 0) ? (
        <div className="vacio">
          <strong>
            No hay turnos del {formatDate(from)} al {formatDate(to)}
          </strong>
          Cargá el primero con el formulario de arriba.
        </div>
      ) : (
        <>
          {report.slots.length > 0 && (
            <div className="reporte-resumen">
              <p className="resumen-presentismo">
                {report.slots.length === 1 ? '1 turno' : `${report.slots.length} turnos`} en el cuadrante,{' '}
                {absent === 1 ? '1 falta' : `${absent} faltas`},{' '}
                {late === 1 ? '1 llegada tarde' : `${late} llegadas tarde`} y {hoursText(worked)} horas trabajadas.
              </p>
              <a className="boton secundario" href={sheetHref} download>
                Descargar planilla
              </a>
            </div>
          )}
          {[...days.entries()].map(([day, slots]) => (
            <section key={day} aria-labelledby={`${id}-${day}`} className="dia-cuadrante">
              <h2 id={`${id}-${day}`}>{dayTitle(day)}</h2>
              <div className="tabla-caja">
                <table>
                  <thead>
                    <tr>
                      <th>Persona</th>
                      <th>Puesto</th>
                      <th>Horario</th>
                      <th>Llegó</th>
                      <th>Se fue</th>
                      <th>Horas</th>
                      <th>Estado</th>
                      <th>
                        <span className="solo-lectores">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {slots.map((slot) => {
                      const summary = attendanceSummary(slot);
                      return (
                        <tr key={slot.id}>
                          <td>{slot.guardName}</td>
                          <td>{slot.guardPostName ?? 'Sin puesto'}</td>
                          <td>
                            {slot.from} a {slot.until}
                          </td>
                          <td>{clockOn(slot.arrivedAt, day)}</td>
                          <td>{slot.onDuty ? 'Sigue de turno' : clockOn(slot.leftAt, day)}</td>
                          <td>{slot.status === 'present' ? hoursText(slot.workedMinutes) : ''}</td>
                          <td>
                            <span className={`etiqueta ${summary.tag}`}>{summary.text}</span>
                          </td>
                          <td>
                            <ConfirmButton
                              label="Quitar del cuadrante"
                              confirmLabel={`Sí, quitar a ${slot.guardName}`}
                              onConfirm={() => remove(slot)}
                              disabled={removal.pending}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
          {report.unplanned.length > 0 && (
            <section aria-labelledby={`${id}-fuera`} className="dia-cuadrante">
              <h2 id={`${id}-fuera`}>Turnos fuera del cuadrante</h2>
              <p className="ayuda">Alguien tomó un puesto sin tener un turno cargado a esa hora.</p>
              <div className="tabla-caja">
                <table>
                  <thead>
                    <tr>
                      <th>Día</th>
                      <th>Persona</th>
                      <th>Puesto</th>
                      <th>Llegó</th>
                      <th>Se fue</th>
                      <th>Horas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.unplanned.map((s) => (
                      <tr key={s.shiftId}>
                        <td>{formatDate(dayOf(s.startedAt))}</td>
                        <td>{s.guardName}</td>
                        <td>{s.guardPostName}</td>
                        <td>{formatTime(s.startedAt)}</td>
                        <td>{s.endedAt ? clockOn(s.endedAt, dayOf(s.startedAt)) : 'Sigue de turno'}</td>
                        <td>{hoursText(s.workedMinutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}
