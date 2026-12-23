import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AuditFacts } from '@/components/audit-facts';
import { Frame } from '@/components/frame';
import { formatDayTime } from '@/lib/labels';
import type { PlatformAuditList } from '@/lib/types';
import { apiSearch, getCommunities, getMe } from '@/server/api';

export const metadata: Metadata = { title: 'Auditoría de la plataforma' };

/** Nombre de cada filtro en la dirección de la página y en la API. */
const FILTERS = [
  ['desde', 'from'],
  ['hasta', 'to'],
  ['quien', 'actor'],
  ['accion', 'action'],
  ['antes', 'before'],
] as const;
type Asked = Partial<Record<(typeof FILTERS)[number][0], string>>;

/**
 * Auditoría de la plataforma: lo que se hizo sin barrio, como crear una empresa, cambiar un precio
 * o un ingreso frenado. Solo el super admin. Lo de cada barrio se ve en la
 * auditoría del barrio.
 */
export default async function PlatformAuditPage({ searchParams }: { searchParams: Promise<Asked> }) {
  const me = await getMe();
  if (!me.assignments.some((a) => a.role === 'super_admin')) notFound();
  const asked = await searchParams;

  const value = (name: keyof Asked) => (typeof asked[name] === 'string' ? asked[name].trim() : '');
  const query = new URLSearchParams();
  for (const [name, apiName] of FILTERS) if (value(name)) query.set(apiName, value(name));
  const [communities, result] = await Promise.all([
    getCommunities(),
    apiSearch<PlatformAuditList>(`/platform/audit${query.size > 0 ? `?${query}` : ''}`),
  ]);

  /** La misma búsqueda, parada en otro punto del registro. */
  const pageHref = (before: string | null) => {
    const next = new URLSearchParams();
    for (const [name] of FILTERS) if (name !== 'antes' && value(name)) next.set(name, value(name));
    if (before) next.set('antes', before);
    return next.size > 0 ? `?${next}` : '?';
  };
  const period = value('desde') && value('hasta') ? 'en el período elegido' : 'en los últimos 7 días';

  return (
    <Frame me={me} manyCommunities={communities.length > 1}>
      <div className="encabezado">
        <div>
          <h1>Auditoría de la plataforma</h1>
          <p>
            Lo que se hizo fuera de un barrio: empresas nuevas, precios y facturación de SurPass, activaciones, cambios
            de contraseña, doble factor e ingresos frenados. Lo de adentro de cada barrio, también su alta, está en la
            auditoría del barrio. Sin fechas, se ven los últimos 7 días.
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
        <div className="campo">
          <label htmlFor="auditoria-quien">Quién lo hizo</label>
          <input
            id="auditoria-quien"
            name="quien"
            defaultValue={value('quien')}
            placeholder="Nombre de la persona"
            maxLength={120}
          />
        </div>
        {result.data && result.data.actions.length > 0 && (
          <div className="campo">
            <label htmlFor="auditoria-accion">Qué se hizo</label>
            <select id="auditoria-accion" name="accion" defaultValue={value('accion')}>
              <option value="">Todo</option>
              {result.data.actions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <button type="submit" className="boton">
          Ver
        </button>
      </form>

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
                </tr>
              </thead>
              <tbody>
                {result.data.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <time dateTime={entry.at}>{formatDayTime(entry.at)}</time>
                    </td>
                    <td>{entry.actorName ?? <span className="apagado">Sin cuenta</span>}</td>
                    <td>
                      {entry.label}
                      <AuditFacts facts={entry.facts} />
                    </td>
                  </tr>
                ))}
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
    </Frame>
  );
}
