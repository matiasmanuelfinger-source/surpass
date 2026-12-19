import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { balanceText, can, formatDate, formatMoney, monthLabel } from '@/lib/labels';
import type { FeeAccount, FeeBalance, FeePeriod } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { AccountCard } from './account-card';
import { IssueForm } from './issue-form';

export const metadata: Metadata = { title: 'Expensas' };

/**
 * Expensas. La administración y su personal liquidan el mes, ven el saldo de cada UF y entran a
 * su cuenta; el vecino ve la cuenta de su UF.
 */
export default async function FeesPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  const base = `/communities/${communityId}/fees`;

  if (can.ownFees(community.actions)) {
    const mine = await apiGet<FeeAccount[]>(`${base}/mine`);
    return (
      <>
        <div className="encabezado">
          <div>
            <h1>Expensas</h1>
            <p>
              La cuenta de tu UF: lo que se liquidó cada mes, las multas y los pagos que registró la administración.
            </p>
          </div>
        </div>
        {mine.length === 0 ? (
          <div className="vacio">
            <strong>No figurás como residente de ninguna UF</strong>
            Si es un error, avisale a la administración.
          </div>
        ) : (
          <div className="pila">
            {mine.map((account) => (
              <AccountCard key={account.lotId} account={account} />
            ))}
          </div>
        )}
      </>
    );
  }
  if (!can.manageFees(community.actions)) notFound();

  const [lots, periods] = await Promise.all([
    apiGet<FeeBalance[]>(`${base}/lots`),
    apiGet<FeePeriod[]>(`${base}/periods`),
  ]);
  const owed = lots.filter((l) => l.balance > 0.005);
  const totalOwed = owed.reduce((sum, l) => sum + l.balance, 0);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Expensas</h1>
          <p>Liquidá el mes con el monto de cada UF y registrá los pagos. Las multas resueltas se suman solas.</p>
        </div>
        <a className="boton secundario" href={`/api/backend${base}/sheet`} download>
          Descargar saldos
        </a>
      </div>

      <section className="seccion" aria-labelledby="saldos">
        <h2 id="saldos">Saldo de cada UF</h2>
        <p className="reporte-resumen">
          {owed.length === 0
            ? 'Todas las UF están al día.'
            : `${owed.length} ${owed.length === 1 ? 'UF debe' : 'UF deben'} ${formatMoney(totalOwed)} en total.`}
        </p>
        {lots.length === 0 ? (
          <div className="vacio">
            <strong>Todavía no hay UF en el padrón</strong>
            Cargá el padrón para liquidar expensas.
          </div>
        ) : (
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>UF</th>
                  <th>Saldo</th>
                  <th>Último pago</th>
                </tr>
              </thead>
              <tbody>
                {lots.map((l) => (
                  <tr key={l.lotId}>
                    <td>
                      <Link href={`/b/${communityId}/expensas/${l.lotId}`}>UF {l.code}</Link>
                    </td>
                    <td>
                      <span className={`etiqueta ${l.balance > 0.005 ? 'roja' : 'verde'}`}>
                        {balanceText(l.balance)}
                      </span>
                    </td>
                    <td>{l.lastPaymentOn ? formatDate(l.lastPaymentOn) : 'Sin pagos'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {lots.length > 0 && <IssueForm communityId={communityId} lots={lots} />}

      {periods.length > 0 && (
        <section className="seccion" aria-labelledby="meses">
          <h2 id="meses">Meses liquidados</h2>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Mes</th>
                  <th>Vence</th>
                  <th>UF</th>
                  <th>Total</th>
                  <th>Liquidó</th>
                </tr>
              </thead>
              <tbody>
                {periods.map((p) => (
                  <tr key={p.id}>
                    <td>{monthLabel(p.period)}</td>
                    <td>{formatDate(p.dueDate)}</td>
                    <td>{p.units}</td>
                    <td>{formatMoney(p.total)}</td>
                    <td>{p.issuedByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
