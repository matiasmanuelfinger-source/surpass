import Link from 'next/link';

export type ReportTab = 'movimientos' | 'rechazos' | 'permanencias' | 'toque-de-queda' | 'totales';

const TABS: [ReportTab, string, string][] = [
  ['movimientos', 'Movimientos', ''],
  ['rechazos', 'Rechazos', '/rechazos'],
  ['permanencias', 'Permanencias excedidas', '/permanencias'],
  ['toque-de-queda', 'Toque de queda', '/toque-de-queda'],
  ['totales', 'Totales', '/totales'],
];

/** Los reportes del barrio. Al cambiar de pestaña se conserva el período elegido. */
export function ReportTabs({
  communityId,
  current,
  period,
}: {
  communityId: string;
  current: ReportTab;
  period: { desde?: string; hasta?: string };
}) {
  const query = new URLSearchParams();
  if (period.desde && period.hasta) {
    query.set('desde', period.desde);
    query.set('hasta', period.hasta);
  }
  const suffix = query.size > 0 ? `?${query}` : '';
  return (
    <nav className="pestanas" aria-label="Reportes">
      {TABS.map(([tab, label, path]) => (
        <Link
          key={tab}
          href={`/b/${communityId}/reportes${path}${suffix}`}
          aria-current={tab === current ? 'page' : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** Lo que llegó en la dirección: texto, o vacío si no vino. */
export const asked = (value: string | string[] | undefined) => (typeof value === 'string' ? value.trim() : '');

/** Desde, hasta y, si el reporte lo admite, la UF. Sin fechas, la API trae los últimos 7 días. */
export function PeriodFilters({
  label,
  values,
  withLot,
}: {
  label: string;
  values: { desde: string; hasta: string; lote?: string };
  withLot: boolean;
}) {
  return (
    <form className="filtros" method="get" aria-label={label}>
      <div className="campo angosto">
        <label htmlFor="reporte-desde">Desde</label>
        <input id="reporte-desde" type="date" name="desde" defaultValue={values.desde} />
      </div>
      <div className="campo angosto">
        <label htmlFor="reporte-hasta">Hasta</label>
        <input id="reporte-hasta" type="date" name="hasta" defaultValue={values.hasta} />
      </div>
      {withLot && (
        <div className="campo angosto">
          <label htmlFor="reporte-lote">UF</label>
          <input id="reporte-lote" name="lote" defaultValue={values.lote} maxLength={30} />
        </div>
      )}
      <button type="submit" className="boton">
        Buscar
      </button>
    </form>
  );
}

/** Arma la consulta a la API con los nombres que ella usa. */
export function apiQuery(values: { desde: string; hasta: string; lote?: string }): string {
  const query = new URLSearchParams();
  if (values.desde) query.set('from', values.desde);
  if (values.hasta) query.set('to', values.hasta);
  if (values.lote) query.set('lot', values.lote);
  return query.size > 0 ? `?${query}` : '';
}

export const periodText = (values: { desde: string; hasta: string }) =>
  values.desde && values.hasta ? 'en el período elegido' : 'en los últimos 7 días';
