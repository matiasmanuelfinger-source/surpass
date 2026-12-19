import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { EMERGENCY_KIND_LABEL, EMERGENCY_OUTCOME_LABEL, can, formatDayTime, formatTime } from '@/lib/labels';
import type { Emergency } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Emergencias' };

/** Cuánto tardó la guardia en tomarla, en minutos redondeados hacia arriba. */
function responseTime(emergency: Emergency): string {
  if (!emergency.attendedAt) return '';
  const seconds = (new Date(emergency.attendedAt).getTime() - new Date(emergency.createdAt).getTime()) / 1000;
  return seconds < 60 ? 'en menos de 1 min' : `en ${Math.ceil(seconds / 60)} min`;
}

function stateText(emergency: Emergency): string {
  if (emergency.state === 'open') return 'Sin tomar';
  if (emergency.state === 'attending') return 'En curso';
  return EMERGENCY_OUTCOME_LABEL[emergency.outcome!];
}

/** Historial de emergencias del barrio, para la administración y el jefe de seguridad. */
export default async function EmergencyHistoryPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.emergencyHistory(community.actions)) notFound();
  const emergencies = await apiGet<Emergency[]>(`/communities/${communityId}/emergencies`);
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Emergencias</h1>
          <p>
            Los avisos que los vecinos hicieron desde el portal, quién de la guardia fue y cómo terminó. Se muestran las
            últimas 200.
          </p>
        </div>
      </div>
      {emergencies.length === 0 ? (
        <div className="vacio">
          <strong>Todavía no hubo emergencias</strong>
          Cuando un vecino avise una desde el portal, la guardia la ve en el puesto y queda acá.
        </div>
      ) : (
        <div className="tabla-caja">
          <table className="emergencias-historial" aria-label="Historial de emergencias">
            <thead>
              <tr>
                <th>Día y hora</th>
                <th>UF</th>
                <th>Qué pasó</th>
                <th>Avisó</th>
                <th>Atendió</th>
                <th className="ancha">Cómo terminó</th>
              </tr>
            </thead>
            <tbody>
              {emergencies.map((emergency) => (
                <tr key={emergency.id}>
                  <td>
                    <time dateTime={emergency.createdAt}>{formatDayTime(emergency.createdAt)}</time>
                  </td>
                  <td>{emergency.lotCode}</td>
                  <td>
                    {EMERGENCY_KIND_LABEL[emergency.kind]}
                    {emergency.note && <span className="apagado"> «{emergency.note}»</span>}
                  </td>
                  <td>{emergency.raisedByName}</td>
                  <td>
                    {emergency.attendedByName ? (
                      <>
                        {emergency.attendedByName} <span className="apagado">{responseTime(emergency)}</span>
                      </>
                    ) : (
                      <span className="apagado">Nadie</span>
                    )}
                  </td>
                  <td>
                    <strong>{stateText(emergency)}</strong>
                    {emergency.closedAt && (
                      <span className="apagado">
                        {' '}
                        a las {formatTime(emergency.closedAt)}, {emergency.closedByName}
                      </span>
                    )}
                    {emergency.closingNotes && <div>{emergency.closingNotes}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
