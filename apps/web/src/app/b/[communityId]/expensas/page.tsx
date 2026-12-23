import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { balanceText, can, formatDate, formatMoney, monthLabel } from '@/lib/labels';
import type { FeeAccount, FeeBalance, FeePeriod, OnlinePaymentSettings, OnlineProvider, PaymentReport } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { AccountCard } from './account-card';
import { IssueForm } from './issue-form';
import { OnlineSettingsForm } from './online-settings';
import { PayButton, PaymentStatus } from './pay-online';
import { ReportPayment, ReviewPaymentReports } from './payment-reports';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: 'Expensas' };

/**
 * Expensas. La administración y su personal liquidan el mes, ven el saldo de cada UF y entran a
 * su cuenta; el vecino ve la cuenta de su UF y, si el barrio cobra en línea, paga su saldo.
 */
export default async function FeesPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ pago?: string; vista?: string }>;
}) {
  const { communityId } = await params;
  const { pago, vista } = await searchParams;
  const community = await getCommunity(communityId);
  const base = `/communities/${communityId}/fees`;

  if (can.ownFees(community.actions)) {
    const [mine, online, reports] = await Promise.all([
      apiGet<FeeAccount[]>(`${base}/mine`),
      apiGet<{ provider: OnlineProvider | null }>(`${base}/online/available`),
      apiGet<PaymentReport[]>(`${base}/payment-reports/mine`),
    ]);
    return (
      <>
        <div className="encabezado">
          <div>
            <h1>Expensas</h1>
            <p>
              La cuenta de tu UF: lo que se liquidó cada mes, las multas y los pagos.
              {online.provider ? ' Podés pagar tu saldo en línea.' : ''}
            </p>
          </div>
        </div>
        {pago && UUID.test(pago) && <PaymentStatus communityId={communityId} intentId={pago} />}
        {mine.length === 0 ? (
          <div className="vacio">
            <strong>No figurás como residente de ninguna UF</strong>
            Si es un error, avisale a la administración.
          </div>
        ) : (
          <div className="pila">
            {mine.map((account) => (
              <AccountCard key={account.lotId} account={account}>
                {online.provider && account.balance > 0.005 && (
                  <PayButton
                    communityId={communityId}
                    lotId={account.lotId}
                    balance={account.balance}
                    provider={online.provider}
                  />
                )}
              </AccountCard>
            ))}
          </div>
        )}
        {mine.length > 0 && <ReportPayment communityId={communityId} accounts={mine} reports={reports} />}
      </>
    );
  }
  if (!can.manageFees(community.actions)) notFound();

  const [lots, periods, online, reports] = await Promise.all([
    apiGet<FeeBalance[]>(`${base}/lots`),
    apiGet<FeePeriod[]>(`${base}/periods`),
    can.configure(community.actions) ? apiGet<OnlinePaymentSettings>(`${base}/online`) : null,
    apiGet<PaymentReport[]>(`${base}/payment-reports`),
  ]);
  const tab =
    vista === 'liquidar'
      ? 'liquidar'
      : vista === 'cobro' && online
        ? 'cobro'
        : vista === 'informados'
          ? 'informados'
          : 'saldos';
  const toReview = reports.filter((r) => r.state === 'pending').length;
  const owed = lots.filter((l) => l.balance > 0.005);
  const totalOwed = owed.reduce((sum, l) => sum + l.balance, 0);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Expensas</h1>
          <p>Liquidá el mes por UF o con un total repartido por coeficiente, y registrá los pagos. Las multas resueltas se suman solas.</p>
        </div>
        <a className="boton secundario" href={`/api/backend${base}/sheet`} download>
          Descargar saldos
        </a>
      </div>

      <nav className="pestanas" aria-label="Partes de las expensas">
        <Link href="?" aria-current={tab === 'saldos' ? 'page' : undefined}>
          Saldos
        </Link>
        {lots.length > 0 && (
          <Link href="?vista=liquidar" aria-current={tab === 'liquidar' ? 'page' : undefined}>
            Liquidar un mes
          </Link>
        )}
        <Link href="?vista=informados" aria-current={tab === 'informados' ? 'page' : undefined}>
          Pagos informados{toReview > 0 ? ` (${toReview})` : ''}
        </Link>
        {online && (
          <Link href="?vista=cobro" aria-current={tab === 'cobro' ? 'page' : undefined}>
            Cobro en línea
          </Link>
        )}
      </nav>

      {tab === 'liquidar' && lots.length > 0 && <IssueForm communityId={communityId} lots={lots} />}

      {tab === 'cobro' && online && <OnlineSettingsForm communityId={communityId} settings={online} />}

      {tab === 'informados' && <ReviewPaymentReports communityId={communityId} reports={reports} />}

      {tab === 'saldos' && (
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
                        <span className={`etiqueta ${l.balance > 0.005 ? 'dorada' : 'verde'}`}>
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
      )}

      {(tab === 'saldos' || tab === 'liquidar') && periods.length > 0 && (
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
