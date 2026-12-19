import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, can, formatDayTime, formatDocument, formatMinutes } from '@/lib/labels';
import type { OverstayReport } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { PeriodFilters, ReportTabs, apiQuery, asked, periodText } from '../tabs';

export const metadata: Metadata = { title: 'Permanencias excedidas' };

type Asked = Partial<Record<'desde' | 'hasta' | 'lote', string>>;

/** Más de un día de más se lee en días: lo que importa es que se quedó. */
function overText(minutes: number): string {
  if (minutes < 24 * 60) return formatMinutes(minutes);
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? 'Más de 1 día' : `Más de ${days.toLocaleString('es-AR')} días`;
}

/** Quién se quedó más de lo que permiten las reglas de acceso del barrio. */
export default async function OverstaysPage({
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

  const values = { desde: asked(query.desde), hasta: asked(query.hasta), lote: asked(query.lote) };
  const suffix = apiQuery(values);
  const base = `/communities/${communityId}/reports/overstays`;
  const result = await apiSearch<OverstayReport>(`${base}${suffix}`);
  const period = periodText(values);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reportes</h1>
          <p>
            Visitas, deliverys, empleados y proveedores que se quedaron más que la permanencia máxima de las reglas de
            acceso. Se cuentan por el día en que entraron.
          </p>
        </div>
      </div>
      <ReportTabs communityId={communityId} current="permanencias" period={values} />
      <PeriodFilters label="Buscar permanencias excedidas" values={values} withLot />

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar con esos filtros. {result.error}
        </p>
      ) : result.data.total === 0 ? (
        <div className="vacio">
          <strong>Nadie se pasó de la permanencia máxima {period}</strong>
          Probá con otro período o sacá el filtro de UF.
        </div>
      ) : (
        <>
          <div className="reporte-resumen">
            <p role="status">
              <strong>
                {result.data.total === 1
                  ? '1 permanencia excedida'
                  : `${result.data.total.toLocaleString('es-AR')} permanencias excedidas`}
              </strong>{' '}
              {period}.
              {result.data.total > result.data.overstays.length &&
                ` Acá se ven las ${result.data.overstays.length} más nuevas; la planilla las trae todas.`}
            </p>
            <a className="boton secundario" href={`/api/backend${base}/export${suffix}`} download>
              Descargar planilla
            </a>
          </div>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th className="ancha">Persona</th>
                  <th>UF</th>
                  <th>Entró</th>
                  <th>Salió</th>
                  <th>Máximo</th>
                  <th>De más</th>
                  <th>Puesto</th>
                </tr>
              </thead>
              <tbody>
                {result.data.overstays.map((row) => (
                  <tr key={row.entryId}>
                    <td>
                      <strong>{row.fullName}</strong> <span className="apagado">{CATEGORY_LABEL[row.category]}</span>
                      {row.documentNumber && (
                        <span className="apagado bloque">DNI {formatDocument(row.documentNumber)}</span>
                      )}
                      {row.plate && <span className="patente">{row.plate}</span>}
                    </td>
                    <td>{row.lotCode}</td>
                    <td>
                      <time dateTime={row.enteredAt}>{formatDayTime(row.enteredAt)}</time>
                    </td>
                    <td>
                      {row.exitedAt ? (
                        <time dateTime={row.exitedAt}>{formatDayTime(row.exitedAt)}</time>
                      ) : (
                        <span className="etiqueta roja">Sigue adentro</span>
                      )}
                    </td>
                    <td>{formatMinutes(row.maxStayMinutes)}</td>
                    <td>
                      <strong>{overText(row.minutesOver)}</strong>
                    </td>
                    <td>{row.guardPostName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
