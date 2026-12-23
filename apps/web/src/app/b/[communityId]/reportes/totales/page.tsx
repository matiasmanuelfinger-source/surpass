import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, can, formatDate } from '@/lib/labels';
import type { DayCounts, TotalsReport } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { PeriodFilters, ReportTabs, apiQuery, asked } from '../tabs';

export const metadata: Metadata = { title: 'Totales' };

type Asked = Partial<Record<'desde' | 'hasta', string>>;

const WEEKDAY = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
/** 2021-04-05 se lee "Lun 05/04/2021". */
const dayLabel = (day: string) => `${WEEKDAY[new Date(`${day}T12:00:00Z`).getUTCDay()]} ${formatDate(day)}`;
const n = (value: number) => value.toLocaleString('es-AR');

const COLUMNS: [keyof DayCounts, string][] = [
  ['entries', 'Ingresos'],
  ['exits', 'Egresos'],
  ['rejections', 'Rechazos'],
  ['blocked', 'Frenados por bloqueo'],
  ['overstays', 'Permanencias excedidas'],
  ['curfew', 'Pasaron el toque de queda'],
];

/** Cuánto se movió el barrio: por día, por puesto y por tipo de ingreso. */
export default async function TotalsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<Asked>;
}) {
  const { communityId } = await params;
  const query = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.reports(community.actions)) notFound();

  const values = { desde: asked(query.desde), hasta: asked(query.hasta) };
  const suffix = apiQuery(values);
  const base = `/communities/${communityId}/reports/totals`;
  const result = await apiSearch<TotalsReport>(`${base}${suffix}`);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reportes</h1>
          <p>
            Cuántos ingresos, egresos y rechazos hubo cada día, en cada puesto y de cada tipo. Sin fechas, los últimos 7
            días.
          </p>
        </div>
      </div>
      <ReportTabs communityId={communityId} current="totales" period={values} />
      <PeriodFilters label="Elegir el período de los totales" values={values} withLot={false} />

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar con esas fechas. {result.error}
        </p>
      ) : (
        <div className="pila totales">
          <div className="reporte-resumen">
            <p role="status">
              Del <strong>{formatDate(result.data.from)}</strong> al <strong>{formatDate(result.data.to)}</strong>.
            </p>
            <a className="boton secundario" href={`/api/backend${base}/export${suffix}`} download>
              Descargar planilla
            </a>
          </div>
          <dl className="resumen" aria-label="Totales del período">
            {COLUMNS.map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{n(result.data.total[key])}</dd>
              </div>
            ))}
          </dl>

          <section aria-labelledby="totales-por-dia">
            <h2 id="totales-por-dia">Por día</h2>
            <div className="tabla-caja">
              <table>
                <thead>
                  <tr>
                    <th>Día</th>
                    {COLUMNS.map(([key, label]) => (
                      <th key={key} className="numero">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.data.days.map((day) => (
                    <tr key={day.day} className={COLUMNS.every(([key]) => day[key] === 0) ? 'apagado' : undefined}>
                      <td>{dayLabel(day.day)}</td>
                      {COLUMNS.map(([key]) => (
                        <td key={key} className="numero">
                          {n(day[key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="totales-columnas">
            <section aria-labelledby="totales-por-puesto">
              <h2 id="totales-por-puesto">Por puesto</h2>
              {result.data.posts.length === 0 ? (
                <p className="apagado">Ningún puesto registró movimientos en el período.</p>
              ) : (
                <div className="tabla-caja">
                  <table>
                    <thead>
                      <tr>
                        <th>Puesto</th>
                        <th className="numero">Ingresos</th>
                        <th className="numero">Egresos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.data.posts.map((post) => (
                        <tr key={post.id}>
                          <td>{post.name}</td>
                          <td className="numero">{n(post.entries)}</td>
                          <td className="numero">{n(post.exits)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section aria-labelledby="totales-por-tipo">
              <h2 id="totales-por-tipo">Ingresos por tipo</h2>
              {result.data.categories.length === 0 ? (
                <p className="apagado">No hubo ingresos en el período.</p>
              ) : (
                <div className="tabla-caja">
                  <table>
                    <thead>
                      <tr>
                        <th>Tipo</th>
                        <th className="numero">Ingresos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.data.categories.map((row) => (
                        <tr key={row.category}>
                          <td>{CATEGORY_LABEL[row.category]}</td>
                          <td className="numero">{n(row.entries)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </>
  );
}
