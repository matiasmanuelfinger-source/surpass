import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, basisText, can, formatDayTime, formatDocument } from '@/lib/labels';
import type { VisitHistory } from '@/lib/types';
import { apiSearch, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Historial de visitas' };

const one = (value: string | string[] | undefined) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '');
const times = (n: number) => (n === 1 ? '1 vez' : `${n.toLocaleString('es-AR')} veces`);

/**
 * Todas las veces que vino una persona (por documento) o un vehículo (por patente): cuándo, a qué
 * UF, en qué vehículos y cuántas veces la UF no la dejó pasar.
 */
export default async function VisitHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { communityId } = await params;
  const query = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.viewAllMovements(community.actions)) notFound();

  const document = one(query.documento);
  const plate = document ? '' : one(query.patente);
  const asked = document ? `document=${encodeURIComponent(document)}` : plate ? `plate=${encodeURIComponent(plate)}` : '';
  const result = asked
    ? await apiSearch<VisitHistory>(`/communities/${communityId}/movements/history?${asked}`)
    : null;
  const who = result?.data
    ? result.data.documentNumber
      ? `${result.data.fullName ?? 'DNI'} (DNI ${formatDocument(result.data.documentNumber)})`
      : `la patente ${result.data.plate}`
    : '';

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Historial de visitas</h1>
          <p>Todas las veces que vino una persona o un vehículo, en todos los puestos del barrio.</p>
        </div>
        <Link className="boton secundario" href={`/b/${communityId}/movimientos`}>
          Volver a movimientos
        </Link>
      </div>

      <form className="filtros" role="search" aria-label="Buscar el historial" method="get">
        <div className="campo">
          <label htmlFor="historial-documento">Documento</label>
          <input id="historial-documento" name="documento" inputMode="numeric" defaultValue={document} />
        </div>
        <div className="campo">
          <label htmlFor="historial-patente">Patente</label>
          <input id="historial-patente" name="patente" defaultValue={plate} />
        </div>
        <button type="submit" className="boton">
          Ver el historial
        </button>
      </form>

      {result === null ? (
        <div className="vacio">
          <strong>Escribí un documento o una patente</strong>
          También llegás acá tocando un nombre en Movimientos o en Adentro ahora.
        </div>
      ) : result.error !== null ? (
        <p className="aviso error" role="alert">
          {result.error}
        </p>
      ) : result.data.entries === 0 && result.data.rejections === 0 ? (
        <div className="vacio">
          <strong>No hay visitas registradas</strong>
          {document ? `Nadie con el DNI ${formatDocument(document)} entró al barrio.` : 'Ningún vehículo con esa patente entró al barrio.'}
        </div>
      ) : (
        <>
          <section className="seccion" aria-label="Resumen de visitas">
            <h2>{who}</h2>
            <dl className="resumen-historial">
              <div>
                <dt>Vino</dt>
                <dd>{times(result.data.entries)}</dd>
              </div>
              {result.data.firstAt && (
                <div>
                  <dt>La primera</dt>
                  <dd>{formatDayTime(result.data.firstAt)}</dd>
                </div>
              )}
              {result.data.lastAt && (
                <div>
                  <dt>La última</dt>
                  <dd>{formatDayTime(result.data.lastAt)}</dd>
                </div>
              )}
              {document && (
                <div>
                  <dt>No la dejaron pasar</dt>
                  <dd>{result.data.rejections === 0 ? 'Nunca' : times(result.data.rejections)}</dd>
                </div>
              )}
            </dl>
            {result.data.lots.length > 0 && (
              <p>
                <strong>A qué UF:</strong>{' '}
                {result.data.lots.map((lot) => `UF ${lot.lotCode} (${times(lot.entries)})`).join(', ')}.
              </p>
            )}
            {result.data.plates.length > 0 && (
              <p>
                <strong>Vehículos:</strong>{' '}
                {result.data.plates.map((p) => (
                  <Link key={p} className="patente" href={`?patente=${encodeURIComponent(p)}`}>
                    {p}
                  </Link>
                ))}
              </p>
            )}
          </section>

          {result.data.movements.length > 0 && (
            <section className="seccion" aria-labelledby="historial-movimientos">
              <h2 id="historial-movimientos">Ingresos y egresos</h2>
              {result.data.movements.length === 200 && (
                <p className="apagado">Se ven los 200 más nuevos. Para los anteriores, usá Reportes.</p>
              )}
              <div className="tabla-caja">
                <table>
                  <thead>
                    <tr>
                      <th>Cuándo</th>
                      <th className="ancha">Quién</th>
                      <th>UF</th>
                      <th>Patente</th>
                      <th>Por qué entró</th>
                      <th>Puesto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.movements.map((movement) => (
                      <tr key={movement.id} className={movement.voided ? 'anulado' : undefined}>
                        <td>
                          <span className={`etiqueta ${movement.direction === 'entry' ? 'verde' : ''}`}>
                            {movement.direction === 'entry' ? 'Entró' : 'Salió'}
                          </span>{' '}
                          <time dateTime={movement.occurredAt}>{formatDayTime(movement.occurredAt)}</time>
                        </td>
                        <td>
                          <strong>{movement.fullName}</strong>{' '}
                          <span className="apagado">{CATEGORY_LABEL[movement.category]}</span>
                          {movement.voided && <span className="etiqueta roja">Anulado</span>}
                        </td>
                        <td>{movement.lotCode}</td>
                        <td>{movement.plate && <span className="patente">{movement.plate}</span>}</td>
                        <td>{basisText(movement)}</td>
                        <td>{movement.guardPostName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {result.data.rejected.length > 0 && (
            <section className="seccion" aria-labelledby="historial-rechazos">
              <h2 id="historial-rechazos">Veces que no la dejaron pasar</h2>
              <ul className="lista-simple">
                {result.data.rejected.map((rejection) => (
                  <li key={rejection.id}>
                    {formatDayTime(rejection.createdAt)}: la UF {rejection.lotCode} no la autorizó (respondió{' '}
                    {rejection.answeredBy}).
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
