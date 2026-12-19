import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  INFRACTION_CATEGORY_LABEL,
  INFRACTION_STATUS_LABEL,
  INFRACTION_STATUS_TAG,
  can,
  formatDayTime,
} from '@/lib/labels';
import type { Infraction } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ReportForm } from './report-form';
import { ResidentInfractionsView } from './resident-view';

export const metadata: Metadata = { title: 'Infracciones' };

/**
 * Infracciones al reglamento. La administración, su personal y el jefe ven las actas del barrio;
 * la guardia y el rondín las labran; el vecino ve las de su UF y manda su descargo.
 */
export default async function InfractionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ estado?: string }>;
}) {
  const { communityId } = await params;
  const { estado } = await searchParams;
  const community = await getCommunity(communityId);
  const base = `/communities/${communityId}/infractions`;
  const reports = can.reportInfractions(community.actions);
  const sees = can.infractions(community.actions);

  if (can.ownInfractions(community.actions) && !reports) {
    const mine = await apiGet<Infraction[]>(`${base}/mine`);
    return <ResidentInfractionsView communityId={communityId} mine={mine} />;
  }
  if (!sees && !reports) notFound();

  const all = estado === 'todas';
  const [list, lots] = await Promise.all([
    sees ? apiGet<Infraction[]>(`${base}?status=${all ? 'all' : 'pending'}`) : Promise.resolve(null),
    reports ? apiGet<{ id: string; code: string }[]>(`${base}/lots`) : Promise.resolve([]),
  ]);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Infracciones</h1>
          <p>
            {sees
              ? 'Las actas al reglamento de cada UF, con el descargo del vecino y cómo se resolvió.'
              : 'Labrá el acta cuando veas una infracción al reglamento. La administración la resuelve.'}
          </p>
        </div>
      </div>

      {list && (
        <>
          <nav className="pestanas" aria-label="Qué actas ver">
            <Link href="?" aria-current={all ? undefined : 'page'}>
              Pendientes
            </Link>
            <Link href="?estado=todas" aria-current={all ? 'page' : undefined}>
              Todas
            </Link>
          </nav>
          {list.length === 0 ? (
            <div className="vacio">
              <strong>{all ? 'Todavía no hay actas' : 'No hay actas pendientes'}</strong>
              {all ? 'Las actas que labre la guardia aparecen acá.' : 'Todas las actas están resueltas.'}
            </div>
          ) : (
            <div className="tabla-caja">
              <table>
                <thead>
                  <tr>
                    <th>Cuándo</th>
                    <th>UF</th>
                    <th>Tipo</th>
                    <th>Qué pasó</th>
                    <th>Labró</th>
                    <th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((i) => (
                    <tr key={i.id}>
                      <td>{formatDayTime(i.occurredAt)}</td>
                      <td>{i.lotCode}</td>
                      <td>{INFRACTION_CATEGORY_LABEL[i.category]}</td>
                      <td>
                        <Link href={`/b/${communityId}/infracciones/${i.id}`}>{i.description}</Link>
                      </td>
                      <td>{i.reportedByName}</td>
                      <td>
                        <span className={`etiqueta ${INFRACTION_STATUS_TAG[i.status]}`}>
                          {INFRACTION_STATUS_LABEL[i.status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {reports && <ReportForm communityId={communityId} lots={lots} />}
    </>
  );
}
