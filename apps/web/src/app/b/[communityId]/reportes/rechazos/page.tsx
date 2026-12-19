import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can, formatDayTime, formatDocument } from '@/lib/labels';
import type { RejectionReport } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { PeriodFilters, ReportTabs, apiQuery, asked, periodText } from '../tabs';

export const metadata: Metadata = { title: 'Rechazos' };

type Asked = Partial<Record<'desde' | 'hasta' | 'lote', string>>;

/** A quién no se dejó entrar: lo rechazó la UF o lo frenó la lista de bloqueo. */
export default async function RejectionsPage({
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
  const base = `/communities/${communityId}/reports/rejections`;
  const result = await apiSearch<RejectionReport>(`${base}${suffix}`);
  const period = periodText(values);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reportes</h1>
          <p>A quién no se dejó entrar: lo rechazó la UF al consultarla o lo frenó la lista de bloqueo.</p>
        </div>
      </div>
      <ReportTabs communityId={communityId} current="rechazos" period={values} />
      <PeriodFilters label="Buscar rechazos" values={values} withLot />

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar con esos filtros. {result.error}
        </p>
      ) : result.data.total === 0 ? (
        <div className="vacio">
          <strong>No hubo rechazos {period}</strong>
          Probá con otro período o sacá el filtro de UF.
        </div>
      ) : (
        <>
          <div className="reporte-resumen">
            <p role="status">
              <strong>
                {result.data.total === 1 ? '1 rechazo' : `${result.data.total.toLocaleString('es-AR')} rechazos`}
              </strong>{' '}
              {period}.
              {result.data.total > result.data.rejections.length &&
                ` Acá se ven los ${result.data.rejections.length} más nuevos; la planilla los trae todos.`}
            </p>
            <a className="boton secundario" href={`/api/backend${base}/export${suffix}`} download>
              Descargar planilla
            </a>
          </div>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Día y hora</th>
                  <th className="ancha">Persona</th>
                  <th>UF</th>
                  <th className="ancha">Por qué no entró</th>
                  <th>Puesto y guardia</th>
                </tr>
              </thead>
              <tbody>
                {result.data.rejections.map((row, index) => (
                  <tr key={`${row.at}-${index}`}>
                    <td>
                      <time dateTime={row.at}>{formatDayTime(row.at)}</time>
                    </td>
                    <td>
                      <strong>{row.fullName}</strong>
                      {row.documentNumber && (
                        <span className="apagado bloque">DNI {formatDocument(row.documentNumber)}</span>
                      )}
                    </td>
                    <td>{row.lotCode ?? <span className="apagado">Sin UF</span>}</td>
                    <td>
                      <span className={`etiqueta ${row.kind === 'block' ? 'roja' : 'dorada'}`}>
                        {row.kind === 'block' ? 'Lista de bloqueo' : 'Consulta a la UF'}
                      </span>
                      <span className="bloque">{row.detail}</span>
                    </td>
                    <td>
                      {row.guardPostName ?? (row.guardName ? '' : 'Equipo del acceso')}
                      {row.guardName && <span className="apagado bloque">{row.guardName}</span>}
                    </td>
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
