import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, can, formatDayTime, formatDocument, formatMinutes, formatTime } from '@/lib/labels';
import type { CurfewReport } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { PeriodFilters, ReportTabs, apiQuery, asked, periodText } from '../tabs';

export const metadata: Metadata = { title: 'Toque de queda' };

type Asked = Partial<Record<'desde' | 'hasta' | 'lote', string>>;

/** Más de un día de más se lee en días: lo que importa es que se quedó. */
function overText(minutes: number): string {
  if (minutes < 24 * 60) return formatMinutes(minutes);
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? 'Más de 1 día' : `Más de ${days.toLocaleString('es-AR')} días`;
}

/** Quién siguió adentro pasado el toque de queda que le tocaba al entrar. */
export default async function CurfewPage({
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
  const base = `/communities/${communityId}/reports/curfew`;
  const result = await apiSearch<CurfewReport>(`${base}${suffix}`);
  const period = periodText(values);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reportes</h1>
          <p>
            Quienes siguieron adentro pasada la hora del toque de queda que les tocó al entrar (por tipo de visita o
            la propia de cada persona del padrón). Se cuentan por el día en que entraron.
          </p>
        </div>
      </div>
      <ReportTabs communityId={communityId} current="toque-de-queda" period={values} />
      <PeriodFilters label="Buscar quién pasó el toque de queda" values={values} withLot />

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar con esos filtros. {result.error}
        </p>
      ) : result.data.total === 0 ? (
        <div className="vacio">
          <strong>Nadie pasó el toque de queda {period}</strong>
          Probá con otro período o sacá el filtro de UF.
        </div>
      ) : (
        <>
          <div className="reporte-resumen">
            <p role="status">
              <strong>
                {result.data.total === 1
                  ? '1 persona pasó el toque de queda'
                  : `${result.data.total.toLocaleString('es-AR')} personas pasaron el toque de queda`}
              </strong>{' '}
              {period}.
              {result.data.total > result.data.curfew.length &&
                ` Acá se ven las ${result.data.curfew.length} más nuevas; la planilla las trae todas.`}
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
                  <th>Toque de queda</th>
                  <th>De más</th>
                  <th>Puesto</th>
                </tr>
              </thead>
              <tbody>
                {result.data.curfew.map((row) => (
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
                    <td>{formatTime(row.curfewAt)}</td>
                    <td>
                      <strong>{overText(row.minutesPast)}</strong>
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
