import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, detailPairs, formatDayTime } from '@/lib/labels';
import type { AuditList } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Auditoría' };

/** Nombre de cada filtro en la dirección de la página y en la API. */
const FILTERS = [
  ['desde', 'from'],
  ['hasta', 'to'],
  ['area', 'area'],
  ['quien', 'actor'],
  ['antes', 'before'],
] as const;
type Asked = Partial<Record<(typeof FILTERS)[number][0], string>>;

/**
 * Registro de auditoría: quién hizo qué y cuándo. Solo se lee. La administración ve todo; el jefe
 * de seguridad, lo de la guardia. Qué ve cada uno lo decide la API.
 */
export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<Asked>;
}) {
  const { communityId } = await params;
  const asked = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.audit(community.actions)) notFound();

  const value = (name: keyof Asked) => (typeof asked[name] === 'string' ? asked[name].trim() : '');
  const query = new URLSearchParams();
  for (const [name, apiName] of FILTERS) if (value(name)) query.set(apiName, value(name));
  const base = `/communities/${communityId}/audit`;
  const result = await apiSearch<AuditList>(`${base}${query.size > 0 ? `?${query}` : ''}`);
  const areas = result.data?.areas ?? (await apiSearch<AuditList>(base)).data?.areas ?? [];

  /** La misma búsqueda, parada en otro punto del registro. */
  const pageHref = (before: string | null) => {
    const next = new URLSearchParams();
    for (const [name] of FILTERS) if (name !== 'antes' && value(name)) next.set(name, value(name));
    if (before) next.set('antes', before);
    return next.size > 0 ? `?${next}` : '?';
  };
  const period = value('desde') && value('hasta') ? 'en el período elegido' : 'en los últimos 7 días';

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Auditoría</h1>
          <p>
            Quién hizo qué y cuándo. Este registro solo se lee: nadie puede cambiarlo ni borrarlo. Sin fechas, se ven los
            últimos 7 días.
          </p>
        </div>
      </div>

      <form className="filtros" method="get" aria-label="Filtrar la auditoría">
        <div className="campo angosto">
          <label htmlFor="auditoria-desde">Desde</label>
          <input id="auditoria-desde" type="date" name="desde" defaultValue={value('desde')} />
        </div>
        <div className="campo angosto">
          <label htmlFor="auditoria-hasta">Hasta</label>
          <input id="auditoria-hasta" type="date" name="hasta" defaultValue={value('hasta')} />
        </div>
        {areas.length > 1 && (
          <div className="campo angosto">
            <label htmlFor="auditoria-area">Área</label>
            <select id="auditoria-area" name="area" defaultValue={value('area')}>
              <option value="">Todas</option>
              {areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="campo">
          <label htmlFor="auditoria-quien">Quién lo hizo</label>
          <input id="auditoria-quien" name="quien" defaultValue={value('quien')} placeholder="Nombre de la persona" maxLength={120} />
        </div>
        <button type="submit" className="boton">
          Ver
        </button>
      </form>

      {areas.length === 1 && <p className="apagado auditoria-alcance">Ves lo que hizo la guardia. El resto del registro lo ve la administración.</p>}

      {result.error !== null ? (
        <p className="aviso error" role="alert">
          No se pudo buscar con esos filtros. {result.error}
        </p>
      ) : result.data.entries.length === 0 ? (
        <div className="vacio">
          <strong>No hay nada registrado con esos filtros {period}</strong>
          Probá con otro período o sacá algún filtro.
        </div>
      ) : (
        <>
          {value('antes') && (
            <p className="auditoria-paso">
              Estás viendo entradas más antiguas. <Link href={pageHref(null)}>Volver a las más nuevas</Link>
            </p>
          )}
          <div className="tabla-caja">
            <table className="auditoria">
              <thead>
                <tr>
                  <th>Día y hora</th>
                  <th>Quién</th>
                  <th className="ancha">Qué hizo</th>
                  <th>Área</th>
                </tr>
              </thead>
              <tbody>
                {result.data.entries.map((entry) => {
                  const pairs = detailPairs(entry.detail);
                  return (
                    <tr key={entry.id}>
                      <td>
                        <time dateTime={entry.at}>{formatDayTime(entry.at)}</time>
                      </td>
                      <td>{entry.actorName ?? <span className="apagado">Sin cuenta</span>}</td>
                      <td>
                        {entry.label}
                        {pairs.length > 0 && (
                          <details className="auditoria-detalle">
                            <summary>Detalle técnico</summary>
                            {pairs.join(' · ')}
                          </details>
                        )}
                      </td>
                      <td>{areas.find((area) => area.id === entry.area)?.label ?? 'Otros'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {result.data.nextBefore && (
            <p className="auditoria-paso">
              <Link className="boton secundario" href={pageHref(result.data.nextBefore)}>
                Ver las 100 anteriores
              </Link>
            </p>
          )}
        </>
      )}
    </>
  );
}
