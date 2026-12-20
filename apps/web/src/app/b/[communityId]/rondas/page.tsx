import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PATROL_STATUS_LABEL, PATROL_STATUS_TAG, can, dayOf, formatDate, formatTime } from '@/lib/labels';
import type { PatrolRound, PatrolSchedule } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { ScheduleList } from './schedule-list';
import { PatrolTabs } from './tabs';

export const metadata: Metadata = { title: 'Rondas' };

/** Las rondas de un día: quién las hizo, por qué recorrido, cuántos puntos marcó y cómo terminó. */
export default async function RoundsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ fecha?: string }>;
}) {
  const { communityId } = await params;
  const { fecha } = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.patrols(community.actions)) notFound();
  const date = fecha || dayOf(new Date());
  const result = await apiSearch<PatrolRound[]>(`/communities/${communityId}/patrols?date=${encodeURIComponent(date)}`);
  const rounds = result.data ?? [];
  const schedule = await apiSearch<PatrolSchedule>(`/communities/${communityId}/patrol-schedule`);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Rondas</h1>
          <p>Cada ronda con los puntos que marcó quien la hizo. Las incompletas dicen por qué.</p>
        </div>
      </div>

      {can.managePatrols(community.actions) && <PatrolTabs communityId={communityId} current="dia" />}

      {schedule.data && <ScheduleList slots={schedule.data.slots} title="Programadas para hoy" />}

      <form className="filtros" method="get" aria-label="Elegir el día">
        <div className="campo angosto">
          <label htmlFor="rondas-dia">Día</label>
          <input id="rondas-dia" type="date" name="fecha" defaultValue={date} required />
        </div>
        <div className="campo angosto al-pie acciones">
          <button type="submit" className="boton secundario">
            Ver ese día
          </button>
        </div>
      </form>

      {result.error ? (
        <p className="aviso error" role="alert">
          {result.error}
        </p>
      ) : rounds.length === 0 ? (
        <div className="vacio">
          <strong>No hubo rondas el {formatDate(date)}</strong>
          Las rondas aparecen acá apenas alguien de la guardia empieza una.
        </div>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Empezó</th>
                <th>Quién</th>
                <th>Recorrido</th>
                <th>Puntos</th>
                <th>Estado</th>
                <th>Terminó</th>
                <th>Motivo</th>
              </tr>
            </thead>
            <tbody>
              {rounds.map((r) => (
                <tr key={r.id}>
                  <td>{formatTime(r.startedAt)}</td>
                  <td>{r.guardName}</td>
                  <td>{r.routeName}</td>
                  <td>
                    {r.scanned} de {r.total}
                  </td>
                  <td>
                    <span className={`etiqueta ${PATROL_STATUS_TAG[r.status]}`}>{PATROL_STATUS_LABEL[r.status]}</span>{' '}
                    {r.late && <span className="etiqueta roja">Demorada</span>}
                  </td>
                  <td>{r.endedAt ? formatTime(r.endedAt) : ''}</td>
                  <td>{r.endNote ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
