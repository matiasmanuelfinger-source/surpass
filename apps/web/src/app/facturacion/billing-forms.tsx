'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMoney, parseMoney } from '@/lib/labels';
import type { BillTo, BillingInvoice, BillingPlan, BillingSubscription } from '@/lib/types';

/** Hoy en hora de Argentina (AAAA-MM-DD). */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

/** Factura el mes a todos los barrios con abono que todavía no tengan factura. */
export function RunButton({ period, label }: { period: string; label: string }) {
  const router = useRouter();
  const run = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);

  function send() {
    void run.run(async () => {
      setNotice(null);
      const made = await api<{ created: number; total: number }>('POST', '/platform/billing/runs', { period });
      setNotice(
        made.created === 0
          ? 'No había barrios para facturar: todos los que tienen abono ya tienen su factura.'
          : `Listo: ${made.created} ${made.created === 1 ? 'factura' : 'facturas'} por ${formatMoney(made.total)}.`,
      );
      router.refresh();
    });
  }

  return (
    <>
      <button type="button" className="boton" onClick={send} disabled={run.pending}>
        {run.pending ? 'Facturando…' : label}
      </button>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <ErrorNote message={run.error} />
    </>
  );
}

/** Registrar el pago de una factura o anularla con motivo. */
export function InvoiceActions({ invoice }: { invoice: BillingInvoice }) {
  const id = useId();
  const router = useRouter();
  const act = useSubmit();
  const [mode, setMode] = useState<'pay' | 'void' | null>(null);
  const [max] = useState(today);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void act.run(async () => {
      if (mode === 'pay') {
        await api('POST', `/platform/billing/invoices/${invoice.id}/payment`, {
          paidOn: String(data.get('paidOn') ?? ''),
          reference: String(data.get('reference') ?? ''),
        });
      } else {
        await api('POST', `/platform/billing/invoices/${invoice.id}/void`, {
          reason: String(data.get('reason') ?? ''),
        });
      }
      setMode(null);
      router.refresh();
    });
  }

  if (!mode) {
    return (
      <span className="acciones">
        <button type="button" className="boton chico" onClick={() => setMode('pay')}>
          Registrar pago
        </button>
        <button type="button" className="boton chico secundario" onClick={() => setMode('void')}>
          Anular
        </button>
      </span>
    );
  }
  return (
    <form className="anular" onSubmit={send}>
      {mode === 'pay' ? (
        <>
          <label htmlFor={`${id}-fecha`}>Fecha del pago</label>
          <input id={`${id}-fecha`} name="paidOn" type="date" required defaultValue={max} max={max} />
          <label htmlFor={`${id}-ref`}>Comprobante (opcional)</label>
          <input id={`${id}-ref`} name="reference" maxLength={120} />
        </>
      ) : (
        <>
          <label htmlFor={`${id}-motivo`}>Motivo</label>
          <input id={`${id}-motivo`} name="reason" required maxLength={500} />
        </>
      )}
      <ErrorNote message={act.error} />
      <span className="acciones">
        <button type="submit" className={`boton chico ${mode === 'void' ? 'peligro' : ''}`} disabled={act.pending}>
          {mode === 'pay' ? 'Guardar el pago' : 'Sí, anular'}
        </button>
        <button type="button" className="boton chico secundario" onClick={() => setMode(null)}>
          Cancelar
        </button>
      </span>
    </form>
  );
}

/** Darle un plan al barrio, cambiárselo o terminar su abono. */
export function SubscriptionForm({ subscription, plans }: { subscription: BillingSubscription; plans: BillingPlan[] }) {
  const id = useId();
  const router = useRouter();
  const save = useSubmit();
  const [mode, setMode] = useState<'plan' | 'end' | null>(null);
  const [max] = useState(today);
  const active = subscription.plan !== null && subscription.endsOn === null;

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save.run(async () => {
      const body =
        mode === 'end'
          ? { plan: null, endsOn: String(data.get('endsOn') ?? '') }
          : {
              plan: String(data.get('plan') ?? ''),
              billTo: String(data.get('billTo') ?? '') as BillTo,
              startsOn: String(data.get('startsOn') ?? ''),
            };
      await api('PUT', `/platform/billing/subscriptions/${subscription.communityId}`, body);
      setMode(null);
      router.refresh();
    });
  }

  if (!mode) {
    return (
      <span className="acciones">
        <button type="button" className="boton chico secundario" onClick={() => setMode('plan')}>
          {subscription.plan ? 'Cambiar el plan' : 'Dar de alta'}
        </button>
        {active && (
          <button type="button" className="boton chico secundario" onClick={() => setMode('end')}>
            Dar de baja
          </button>
        )}
      </span>
    );
  }
  return (
    <form className="anular" aria-label={`Abono de ${subscription.communityName}`} onSubmit={send}>
      {mode === 'end' ? (
        <>
          <label htmlFor={`${id}-fin`}>Último día del abono</label>
          <input id={`${id}-fin`} name="endsOn" type="date" required defaultValue={max} />
        </>
      ) : (
        <>
          <label htmlFor={`${id}-plan`}>Plan</label>
          <select id={`${id}-plan`} name="plan" defaultValue={subscription.plan ?? plans[0]?.code}>
            {plans.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
          <label htmlFor={`${id}-a`}>Se factura</label>
          <select id={`${id}-a`} name="billTo" defaultValue={subscription.billTo ?? 'community'}>
            <option value="community">Al barrio</option>
            {subscription.organizationName && <option value="organization">A la organización</option>}
          </select>
          <label htmlFor={`${id}-desde`}>Desde</label>
          <input
            id={`${id}-desde`}
            name="startsOn"
            type="date"
            required
            defaultValue={subscription.startsOn ?? `${max.slice(0, 7)}-01`}
          />
        </>
      )}
      <ErrorNote message={save.error} />
      <span className="acciones">
        <button type="submit" className="boton chico" disabled={save.pending}>
          {mode === 'end' ? 'Dar de baja' : 'Guardar el abono'}
        </button>
        <button type="button" className="boton chico secundario" onClick={() => setMode(null)}>
          Cancelar
        </button>
      </span>
    </form>
  );
}

/** El precio por UF y la puesta en marcha de un plan. */
export function PlanPriceForm({ plan }: { plan: BillingPlan }) {
  const id = useId();
  const router = useRouter();
  const save = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save.run(async () => {
      setNotice(null);
      await api('PUT', `/platform/billing/plans/${plan.code}`, {
        pricePerUnit: parseMoney(String(data.get('pricePerUnit') ?? '')) ?? 0,
        setupFee: parseMoney(String(data.get('setupFee') ?? '')) ?? 0,
      });
      setNotice(`Guardaste el precio del plan ${plan.name}.`);
      router.refresh();
    });
  }

  const shown = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  return (
    <form className="ficha plan-precio" aria-label={`Plan ${plan.name}`} onSubmit={send}>
      <h3>{plan.name}</h3>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <div className="ficha-fila">
        <div className="campo angosto">
          <label htmlFor={`${id}-uf`}>Precio por UF al mes</label>
          <input
            id={`${id}-uf`}
            name="pricePerUnit"
            inputMode="decimal"
            defaultValue={shown(plan.pricePerUnit)}
            required
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${id}-pm`}>Puesta en marcha</label>
          <input id={`${id}-pm`} name="setupFee" inputMode="decimal" defaultValue={shown(plan.setupFee)} required />
        </div>
      </div>
      <ErrorNote message={save.error} />
      <div className="acciones">
        <button type="submit" className="boton secundario" disabled={save.pending}>
          {save.pending ? 'Guardando…' : 'Guardar el precio'}
        </button>
      </div>
    </form>
  );
}
