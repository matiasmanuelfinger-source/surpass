import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, basisText, can, formatDayTime, formatDocument } from '@/lib/labels';
import type { MovementCategory, MovementReport } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';
import { ReportTabs } from './tabs';

export const metadata: Metadata = { title: 'Reportes' };

/** Nombre de cada filtro en la dirección de la página y en la API. */
const FILTERS = [
  ['desde', 'from'],
  ['hasta', 'to'],
  ['lote', 'lot'],
  ['persona', 'person'],
  ['patente', 'plate'],
  ['guardia', 'guardId'],
  ['sentido', 'direction'],
  ['tipo', 'category'],
] as const;
type Asked = Partial<Record<(typeof FILTERS)[number][0], string>>;

/**
 * Reporte de movimientos: busca en cualquier período por UF, persona, patente y guardia, y lo
 * descarga como planilla. Qué filtros valen lo decide la API; si uno no vale, se muestra por qué.
 */
export default async function ReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<Asked>;
}) {
  const { communityId } = await params;
  const asked = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.reports(community.actions)) notFound();

  const query = new URLSearchParams();
  for (const [name, apiName] of FILTERS) {
    const value = typeof asked[name] === 'string' ? asked[name].trim() : '';
    if (value) query.set(apiName, value);
  }
  const suffix = query.size > 0 ? `?${query}` : '';
  const base = `/communities/${communityId}/reports/movements`;
  const result = await apiSearch<MovementReport>(`${base}${suffix}`);
  // Si un filtro no vale, igual hacen falta los guardias para volver a armar el formulario.
  const guards = result.data?.guards ?? (await apiSearch<MovementReport>(base)).data?.guards ?? [];
  const value = (name: keyof Asked) => (typeof asked[name] === 'string' ? asked[name] : '');
  const period = value('desde') && value('hasta') ? 'en el período elegido' : 'en los últimos 7 días';

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reportes</h1>
          <p>Buscá ingresos y egresos de cualquier período y descargalos como planilla. Sin fechas, se ven los últimos 7 días.</p>
        </div>
      </div>
      <ReportTabs communityId={communityId} current="movimientos" period={{ desde: value('desde'), hasta: value('hasta') }} />

      <form className="filtros" method="get" aria-label="Buscar movimientos">
        <div className="campo angosto">
          <label htmlFor="reporte-desde">Desde</label>
          <input id="reporte-desde" type="date" name="desde" defaultValue={value('desde')} />
        </div>
        <div className="campo angosto">
          <label htmlFor="reporte-hasta">Hasta</label>
          <input id="reporte-hasta" type="date" name="hasta" defaultValue={value('hasta')} />
        </div>
        <div className="campo angosto">
          <label htmlFor="reporte-lote">UF</label>
          <input id="reporte-lote" name="lote" defaultValue={value('lote')} maxLength={30} />
        </div>
        <div className="campo">
          <label htmlFor="reporte-persona">Persona</label>
          <input id="reporte-persona" name="persona" defaultValue={value('persona')} placeholder="Nombre o documento" maxLength={120} />
        </div>
        <div className="campo angosto">
          <label htmlFor="reporte-patente">Patente</label>
          <input id="reporte-patente" name="patente" defaultValue={value('patente')} maxLength={12} />
        </div>
        <div className="campo angosto">
          <label htmlFor="reporte-guardia">Guardia</label>
          <select id="reporte-guardia" name="guardia" defaultValue={value('guardia')}>
            <option value="">Todos</option>
            {guards.map((guard) => (
              <option key={guard.id} value={guard.id}>
                {guard.name}
              </option>
            ))}
          </select>
        </div>
        <div className="campo angosto">
          <label htmlFor="reporte-sentido">Movimiento</label>
          <select id="reporte-sentido" name="sentido" defaultValue={value('sentido')}>
            <option value="">Todos</option>
            <option value="entry">Ingresos</option>
            <option value="exit">Egresos</option>
          </select>
        </div>
        <div className="campo angosto">
          <label htmlFor="reporte-tipo">Tipo</label>
          <select id="reporte-tipo" name="tipo" defaultValue={value('tipo')}>
            <option value="">Todos</option>
            {(Object.keys(CATEGORY_LABEL) as MovementCategory[]).map((category) => (
              <option key={category} value={category}>
                {CATEGORY_LABEL[category]}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="boton">
          Buscar
        </button>
      </form>

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar con esos filtros. {result.error}
        </p>
      ) : result.data.total === 0 ? (
        <div className="vacio">
          <strong>No hay movimientos con esos filtros {period}</strong>
          Probá con otro período o sacá algún filtro.
        </div>
      ) : (
        <>
          <div className="reporte-resumen">
            <p role="status">
              <strong>
                {result.data.total === 1 ? '1 movimiento' : `${result.data.total.toLocaleString('es-AR')} movimientos`}
              </strong>{' '}
              {period}.
              {result.data.total > result.data.movements.length &&
                ` Acá se ven los ${result.data.movements.length} más nuevos; la planilla los trae todos.`}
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
                  <th>Movimiento</th>
                  <th className="ancha">Persona</th>
                  <th>UF</th>
                  <th>Patente</th>
                  <th>Autorización</th>
                  <th>Puesto y guardia</th>
                </tr>
              </thead>
              <tbody>
                {result.data.movements.map((movement) => (
                  <tr key={movement.id} className={movement.voided ? 'anulado' : undefined}>
                    <td>
                      <time dateTime={movement.occurredAt}>{formatDayTime(movement.occurredAt)}</time>
                    </td>
                    <td>
                      <span className={`sentido ${movement.direction === 'entry' ? 'entro' : 'salio'}`}>
                        {movement.direction === 'entry' ? 'Entró' : 'Salió'}
                      </span>{' '}
                      <span className="apagado">{CATEGORY_LABEL[movement.category]}</span>
                    </td>
                    <td>
                      <strong>{movement.fullName}</strong>
                      {movement.companions > 0 && <span className="apagado"> + {movement.companions}</span>}
                      {movement.documentNumber && <span className="apagado bloque">DNI {formatDocument(movement.documentNumber)}</span>}
                      {movement.voided && <span className="etiqueta roja">Anulado</span>}
                      {movement.correction && !movement.voided && <span className="etiqueta dorada">Corregido</span>}
                    </td>
                    <td>{movement.lotCode}</td>
                    <td>{movement.plate && <span className="patente">{movement.plate}</span>}</td>
                    <td>{basisText(movement)}</td>
                    <td>
                      {movement.guardPostName}
                      <span className="apagado bloque">{movement.guardName}</span>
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
