import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { WORKER_STATE_LABEL, can, formatDate, formatDayTime, weekdaysText } from '@/lib/labels';
import type { OwnWork } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Obras de mi UF' };

const STATE_LABEL: Record<OwnWork['state'], string> = {
  upcoming: 'Por empezar',
  active: 'En curso',
  ended: 'Vencida',
  closed: 'Terminada',
};
const STATE_TAG: Record<OwnWork['state'], string> = { upcoming: 'dorada', active: 'verde', ended: 'roja', closed: '' };

/**
 * Portal del vecino: las obras de su UF que cargó la administración, con su personal y si cada
 * uno puede entrar hoy. Para cargar o cambiar una obra, se habla con la administración.
 */
export default async function OwnWorksPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.ownWorks(community.actions)) notFound();
  const works = await apiGet<OwnWork[]>(`/communities/${communityId}/works/mine`);
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Obras de mi UF</h1>
          <p>Las obras que la administración cargó para tu UF y el personal que la guardia deja entrar.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>Para sumar a alguien, renovar un seguro o cargar una obra nueva, hablá con la administración.</p>
          </details>
        </div>
      </div>

      {works.length === 0 ? (
        <div className="vacio">
          <strong>Tu UF no tiene obras</strong>
          Cuando la administración cargue una, aparece acá con su personal.
        </div>
      ) : (
        <div className="pila">
          {works.map((work) => (
            <article key={work.id} className={`obra ${work.state}`} aria-label={`Obra: ${work.description}`}>
              <div className="obra-cabeza">
                <h2>
                  UF {work.lotCode}: {work.description}
                </h2>
                <span className={`etiqueta ${STATE_TAG[work.state]}`}>{STATE_LABEL[work.state]}</span>
              </div>
              <p>
                {work.contractor}
                {work.managerName && (
                  <>
                    {' '}
                    · responsable {work.managerName}
                    {work.managerPhone && <> ({work.managerPhone})</>}
                  </>
                )}
              </p>
              <p>
                Del {formatDate(work.validFrom)} al {formatDate(work.validUntil)} · {weekdaysText(work.weekdays)}, de{' '}
                {work.timeFrom} a {work.timeUntil}
              </p>
              {work.closedAt && (
                <p className="apagado">
                  <strong>Se dio por terminada el {formatDayTime(work.closedAt)}:</strong> {work.closeReason}
                </p>
              )}
              <table className="obra-personal" aria-label={`Personal de la obra: ${work.description}`}>
                <thead>
                  <tr>
                    <th>Nombre</th>
                    <th>Seguro hasta</th>
                    <th>Hoy</th>
                  </tr>
                </thead>
                <tbody>
                  {work.workers.length === 0 && (
                    <tr>
                      <td colSpan={3} className="apagado">
                        Todavía no hay personal cargado.
                      </td>
                    </tr>
                  )}
                  {work.workers.map((worker) => (
                    <tr key={`${worker.fullName}-${worker.insuranceUntil}`}>
                      <td>{worker.fullName}</td>
                      <td>{formatDate(worker.insuranceUntil)}</td>
                      <td>
                        <span
                          className={`etiqueta ${worker.state === 'valid' ? 'verde' : worker.state === 'insurance_expired' ? 'roja' : ''}`}
                        >
                          {WORKER_STATE_LABEL[worker.state]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
