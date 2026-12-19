import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Frame } from '@/components/frame';
import {
  BILL_TO_LABEL,
  INVOICE_STATUS_LABEL,
  INVOICE_STATUS_TAG,
  formatDate,
  formatMoney,
  invoiceSummary,
  monthLabel,
} from '@/lib/labels';
import type { BillingInvoice, BillingPlan, BillingSubscription } from '@/lib/types';
import { apiGet, getCommunities, getMe } from '@/server/api';
import { InvoiceActions, PlanPriceForm, RunButton, SubscriptionForm } from './billing-forms';

export const metadata: Metadata = { title: 'Facturación' };

/** El mes de hoy en Argentina (AAAA-MM). */
const thisMonth = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date()).slice(0, 7);

/**
 * Consola de facturación de SurPass: lo que Sistemas Informáticos del Sur le cobra a cada barrio.
 * Las facturas del mes, el abono de cada barrio y el precio de cada plan.
 */
export default async function BillingPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const me = await getMe();
  if (!me.assignments.some((a) => a.role === 'super_admin')) notFound();
  const { mes } = await searchParams;
  const period = mes && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes) ? mes : thisMonth();
  const [communities, plans, subscriptions, invoices] = await Promise.all([
    getCommunities(),
    apiGet<BillingPlan[]>('/platform/billing/plans'),
    apiGet<BillingSubscription[]>('/platform/billing/subscriptions'),
    apiGet<BillingInvoice[]>(`/platform/billing/invoices?period=${period}`),
  ]);
  const planName = new Map(plans.map((p) => [p.code, p.name]));

  return (
    <Frame me={me} manyCommunities={communities.length > 1}>
      <div className="encabezado">
        <div>
          <h1>Facturación</h1>
          <p>
            Lo que SurPass le cobra a cada barrio: un abono por UF activa según su plan y la puesta en marcha en la
            primera factura. Las facturas fiscales se hacen aparte, con estos montos.
          </p>
        </div>
      </div>

      <section className="seccion" aria-labelledby="facturas">
        <div className="obra-cabeza">
          <h2 id="facturas">Facturas de {monthLabel(period)}</h2>
          <form className="mes-elegido" method="get">
            <label htmlFor="mes">Mes</label>
            <input id="mes" name="mes" type="month" defaultValue={period} />
            <button type="submit" className="boton chico secundario">
              Ver el mes
            </button>
          </form>
        </div>
        <p className="reporte-resumen">{invoiceSummary(invoices)}</p>
        <div className="acciones">
          <RunButton period={period} label={`Facturar ${monthLabel(period).toLowerCase()}`} />
          {invoices.length > 0 && (
            <a
              className="boton secundario"
              href={`/api/backend/platform/billing/invoices/sheet?period=${period}`}
              download
            >
              Descargar planilla
            </a>
          )}
        </div>
        {invoices.length > 0 && (
          <div className="tabla-caja facturas">
            <table>
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Barrio</th>
                  <th>Plan</th>
                  <th className="numero">UF</th>
                  <th className="numero">Total</th>
                  <th>Estado</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((i) => (
                  <tr key={i.id} className={i.status === 'void' ? 'anulado' : undefined}>
                    <td>{i.customerName}</td>
                    <td>{i.communityName}</td>
                    <td>{i.planName}</td>
                    <td className="numero">{i.units}</td>
                    <td className="numero">
                      {formatMoney(i.total)}
                      {i.setupFee > 0 && <small className="apagado">Con puesta en marcha</small>}
                    </td>
                    <td>
                      <span className={`etiqueta ${INVOICE_STATUS_TAG[i.status]}`}>
                        {INVOICE_STATUS_LABEL[i.status]}
                      </span>
                      {i.status === 'paid' && (
                        <small className="apagado">
                          {[`El ${formatDate(i.paidOn!)}`, i.paymentReference].filter(Boolean).join(' · ')}
                        </small>
                      )}
                      {i.status === 'void' && <small className="apagado">Motivo: {i.voidReason}</small>}
                    </td>
                    <td>{i.status === 'pending' && <InvoiceActions invoice={i} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="seccion" aria-labelledby="abonos">
        <h2 id="abonos">Abono de cada barrio</h2>
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Barrio</th>
                <th>Organización</th>
                <th className="numero">UF activas</th>
                <th>Plan</th>
                <th>Se factura</th>
                <th>Vigencia</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {subscriptions.map((s) => (
                <tr key={s.communityId}>
                  <td>{s.communityName}</td>
                  <td>{s.organizationName ?? <span className="apagado">Sin organización</span>}</td>
                  <td className="numero">{s.activeUnits}</td>
                  <td>{s.plan ? planName.get(s.plan) : <span className="apagado">Sin abono</span>}</td>
                  <td>{s.billTo ? BILL_TO_LABEL[s.billTo] : ''}</td>
                  <td>
                    {s.startsOn &&
                      (s.endsOn
                        ? `Del ${formatDate(s.startsOn)} al ${formatDate(s.endsOn)}`
                        : `Desde el ${formatDate(s.startsOn)}`)}
                  </td>
                  <td>
                    <SubscriptionForm subscription={s} plans={plans} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="seccion" aria-labelledby="planes">
        <h2 id="planes">Planes</h2>
        <p className="apagado">
          Un precio nuevo rige para las facturas que se hagan desde ahora; lo ya facturado no cambia.
        </p>
        <div className="planes">
          {plans.map((p) => (
            <PlanPriceForm key={p.code} plan={p} />
          ))}
        </div>
      </section>
    </Frame>
  );
}
