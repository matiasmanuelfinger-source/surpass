'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatCheckpointCode, patrolScheduleText, splitTimes } from '@/lib/labels';
import type { Checkpoint, PatrolRoute } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const days = (data: FormData) => data.getAll('weekdays').map(Number);

const DAYS: [number, string][] = [
  [1, 'Lun'],
  [2, 'Mar'],
  [3, 'Mié'],
  [4, 'Jue'],
  [5, 'Vie'],
  [6, 'Sáb'],
  [7, 'Dom'],
];

/** Días y horarios de las rondas programadas de un recorrido. Sin horarios, no hay programadas. */
function ScheduleFields({ idPrefix, weekdays, times }: { idPrefix: string; weekdays: number[]; times: string[] }) {
  return (
    <div className="ficha-fila">
      <fieldset className="opciones dias">
        <legend>Días de las rondas</legend>
        {DAYS.map(([value, label]) => (
          <label key={value}>
            <input type="checkbox" name="weekdays" value={value} defaultChecked={weekdays.includes(value)} />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="campo">
        <label htmlFor={`${idPrefix}-horarios`}>Horarios (opcional)</label>
        <input
          id={`${idPrefix}-horarios`}
          name="times"
          defaultValue={times.join(', ')}
          placeholder="08:00, 14:00, 22:00"
          inputMode="numeric"
        />
        <small>En 24 h, separados por coma. Si nadie la empieza hasta media hora después, figura que no se hizo.</small>
      </div>
    </div>
  );
}

export function PatrolSetupView({
  communityId,
  checkpoints,
  routes,
}: {
  communityId: string;
  checkpoints: Checkpoint[];
  routes: PatrolRoute[];
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const [notice, setNotice] = useState<string | null>(null);
  const pointForm = useSubmit();
  const active = checkpoints.filter((p) => !p.retiredAt);

  function addPoint(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void pointForm.run(async () => {
      setNotice(null);
      const made = await api<Checkpoint>('POST', `${base}/checkpoints`, {
        name: text(data, 'name'),
        hint: text(data, 'hint'),
      });
      setNotice(`${made.name} ya es un punto de control. Imprimí su hoja y pegala en el lugar.`);
      element.reset();
      router.refresh();
    });
  }

  return (
    <>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <section className="seccion" aria-labelledby={`${id}-puntos`}>
        <div className="obra-cabeza">
          <h2 id={`${id}-puntos`}>Puntos de control ({active.length})</h2>
          {active.length > 0 && <Link href={`/b/${communityId}/rondas/imprimir`}>Imprimir los puntos</Link>}
        </div>

        <form className="ficha" aria-labelledby={`${id}-alta`} onSubmit={addPoint}>
          <h3 id={`${id}-alta`}>Dar de alta un punto</h3>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-nombre`}>Nombre</label>
                <input id={`${id}-nombre`} name="name" required maxLength={80} placeholder="Portón del fondo" />
              </div>
              <div className="campo">
                <label htmlFor={`${id}-donde`}>Dónde está (opcional)</label>
                <input
                  id={`${id}-donde`}
                  name="hint"
                  maxLength={200}
                  placeholder="Junto a la laguna, en el poste de luz"
                />
              </div>
            </div>
            <ErrorNote message={pointForm.error} />
            <div className="acciones">
              <button type="submit" className="boton" disabled={pointForm.pending}>
                {pointForm.pending ? 'Guardando…' : 'Dar de alta el punto'}
              </button>
            </div>
          </div>
        </form>

        {checkpoints.length === 0 ? (
          <div className="vacio">
            <strong>Todavía no hay puntos de control</strong>
            Dalos de alta acá: cada uno tiene un código que el rondín marca al pasar.
          </div>
        ) : (
          checkpoints.map((p) => <PointCard key={p.id} point={p} base={base} onDone={setNotice} />)
        )}
      </section>

      <section className="seccion" aria-labelledby={`${id}-recorridos`}>
        <h2 id={`${id}-recorridos`}>Recorridos ({routes.filter((r) => !r.retiredAt).length})</h2>
        {active.length === 0 ? (
          <p className="apagado">Para armar un recorrido, primero da de alta los puntos.</p>
        ) : (
          <RouteForm base={base} points={active} onDone={setNotice} />
        )}
        {routes.map((r) => (
          <RouteCard key={r.id} route={r} base={base} onDone={setNotice} />
        ))}
      </section>
    </>
  );
}

function PointCard({ point, base, onDone }: { point: Checkpoint; base: string; onDone: (m: string) => void }) {
  const router = useRouter();
  const action = useSubmit();
  const run = (path: string, message: string) =>
    void action.run(async () => {
      await api('POST', `${base}/checkpoints/${point.id}/${path}`, {});
      onDone(message);
      router.refresh();
    });
  return (
    <article className={`obra punto${point.retiredAt ? ' closed' : ''}`} aria-label={`Punto ${point.name}`}>
      <div className="obra-cabeza">
        <h3>{point.name}</h3>
        {point.retiredAt ? (
          <span className="etiqueta">Dado de baja</span>
        ) : (
          <span className="codigo-punto">{formatCheckpointCode(point.code)}</span>
        )}
      </div>
      {point.hint && <p className="apagado">{point.hint}</p>}
      <ErrorNote message={action.error} />
      <div className="acciones">
        {point.retiredAt ? (
          <button
            type="button"
            className="boton chico secundario"
            disabled={action.pending}
            onClick={() => run('reactivate', `${point.name} volvió a estar en servicio.`)}
          >
            Volver a poner en servicio
          </button>
        ) : (
          <>
            <ConfirmButton
              label="Cambiar el código"
              confirmLabel="Sí, cambiar el código"
              disabled={action.pending}
              onConfirm={() => run('new-code', `${point.name} tiene un código nuevo: reimprimí su hoja.`)}
            />
            <ConfirmButton
              label="Dar de baja"
              confirmLabel="Sí, dar de baja"
              disabled={action.pending}
              onConfirm={() => run('retire', `${point.name} quedó dado de baja.`)}
            />
          </>
        )}
      </div>
    </article>
  );
}

/** Arma un recorrido sumando los puntos en el orden en que se recorren. */
function RouteForm({ base, points, onDone }: { base: string; points: Checkpoint[]; onDone: (m: string) => void }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [chosen, setChosen] = useState<string[]>([]);
  const [pick, setPick] = useState(points[0]?.id ?? '');
  const nameOf = (pointId: string) => points.find((p) => p.id === pointId)?.name ?? '';

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void form.run(async () => {
      const made = await api<PatrolRoute>('POST', `${base}/patrol-routes`, {
        name: text(data, 'name'),
        maxMinutes: Number(text(data, 'maxMinutes')),
        checkpointIds: chosen,
        weekdays: days(data),
        times: splitTimes(text(data, 'times')),
      });
      onDone(`El recorrido ${made.name} ya se puede recorrer.`);
      element.reset();
      setChosen([]);
      router.refresh();
    });
  }

  return (
    <form className="ficha" aria-labelledby={`${id}-armar`} onSubmit={save}>
      <h3 id={`${id}-armar`}>Armar un recorrido</h3>
      <div className="ficha-campos">
        <div className="ficha-fila">
          <div className="campo">
            <label htmlFor={`${id}-nombre`}>Nombre del recorrido</label>
            <input id={`${id}-nombre`} name="name" required maxLength={80} placeholder="Perímetro de noche" />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-minutos`}>Minutos para hacerlo</label>
            <input id={`${id}-minutos`} name="maxMinutes" type="number" min={5} max={480} required defaultValue={30} />
          </div>
        </div>
        <div className="ficha-fila">
          <div className="campo">
            <label htmlFor={`${id}-punto`}>Punto</label>
            <select id={`${id}-punto`} value={pick} onChange={(e) => setPick(e.target.value)}>
              {points.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="campo angosto al-pie acciones">
            <button
              type="button"
              className="boton secundario"
              disabled={!pick || chosen.includes(pick)}
              onClick={() => setChosen((c) => [...c, pick])}
            >
              Sumar el punto
            </button>
          </div>
        </div>
        <ScheduleFields idPrefix={id} weekdays={[1, 2, 3, 4, 5, 6, 7]} times={[]} />
        {chosen.length === 0 ? (
          <p className="apagado">Sumá los puntos en el orden en que se recorren.</p>
        ) : (
          <ol className="puntos-recorrido" aria-label="Puntos del recorrido">
            {chosen.map((pointId) => (
              <li key={pointId}>
                {nameOf(pointId)}{' '}
                <button
                  type="button"
                  className="boton chico secundario"
                  onClick={() => setChosen((c) => c.filter((x) => x !== pointId))}
                >
                  Sacar
                </button>
              </li>
            ))}
          </ol>
        )}
        <ErrorNote message={form.error} />
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending || chosen.length === 0}>
            {form.pending ? 'Guardando…' : 'Guardar el recorrido'}
          </button>
        </div>
      </div>
    </form>
  );
}

function RouteCard({ route, base, onDone }: { route: PatrolRoute; base: string; onDone: (m: string) => void }) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const schedule = useSubmit();
  function saveSchedule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void schedule.run(async () => {
      const saved = await api<PatrolRoute>('POST', `${base}/patrol-routes/${route.id}`, {
        name: route.name,
        maxMinutes: route.maxMinutes,
        checkpointIds: route.checkpoints.map((p) => p.id),
        weekdays: days(data),
        times: splitTimes(text(data, 'times')),
      });
      onDone(`${route.name}: ${patrolScheduleText(saved.weekdays, saved.times).toLowerCase()}.`);
      router.refresh();
    });
  }
  const run = (path: string, message: string) =>
    void action.run(async () => {
      await api('POST', `${base}/patrol-routes/${route.id}/${path}`, {});
      onDone(message);
      router.refresh();
    });
  return (
    <article className={`obra punto${route.retiredAt ? ' closed' : ''}`} aria-label={`Recorrido ${route.name}`}>
      <div className="obra-cabeza">
        <h3>{route.name}</h3>
        {route.retiredAt && <span className="etiqueta">Dado de baja</span>}
      </div>
      <p>{route.checkpoints.map((p) => p.name).join(', ')}</p>
      <p className="apagado">Hasta {route.maxMinutes} minutos para hacerlo.</p>
      <p className="apagado">{patrolScheduleText(route.weekdays, route.times)}.</p>
      {!route.retiredAt && (
        <details className="como-funciona">
          <summary>Cambiar los horarios</summary>
          <form aria-label={`Horarios de ${route.name}`} onSubmit={saveSchedule}>
            <ScheduleFields idPrefix={id} weekdays={route.weekdays} times={route.times} />
            <ErrorNote message={schedule.error} />
            <div className="acciones">
              <button type="submit" className="boton chico" disabled={schedule.pending}>
                Guardar los horarios
              </button>
            </div>
          </form>
        </details>
      )}
      <ErrorNote message={action.error} />
      <div className="acciones">
        {route.retiredAt ? (
          <button
            type="button"
            className="boton chico secundario"
            disabled={action.pending}
            onClick={() => run('reactivate', `El recorrido ${route.name} volvió a estar en servicio.`)}
          >
            Volver a poner en servicio
          </button>
        ) : (
          <ConfirmButton
            label="Dar de baja"
            confirmLabel="Sí, dar de baja"
            disabled={action.pending}
            onConfirm={() => run('retire', `El recorrido ${route.name} quedó dado de baja.`)}
          />
        )}
      </div>
    </article>
  );
}
