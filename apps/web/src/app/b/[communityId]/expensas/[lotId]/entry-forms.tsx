'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { PAYMENT_METHOD_LABEL, formatMoney, parseMoney } from '@/lib/labels';
import type { LedgerEntry, PaymentMethod } from '@/lib/types';

/** Hoy en hora de Argentina (AAAA-MM-DD). */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

/** Registrar un pago de la UF: monto, medio, fecha y comprobante. */
export function PaymentForm({ communityId, lotId, code }: { communityId: string; lotId: string; code: string }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [max] = useState(today);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void form.run(async () => {
      setNotice(null);
      const made = await api<LedgerEntry>('POST', `/communities/${communityId}/fees/payments`, {
        lotId,
        amount: parseMoney(String(data.get('amount') ?? '')) ?? 0,
        method: String(data.get('method') ?? '') as PaymentMethod,
        paidOn: String(data.get('paidOn') ?? ''),
        reference: String(data.get('reference') ?? ''),
      });
      setNotice(`Registraste un pago de ${formatMoney(-made.amount)} de la UF ${code}.`);
      element.reset();
      router.refresh();
    });
  }

  return (
    <form className="ficha seccion" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Registrar un pago</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <div className="ficha-campos">
        <div className="ficha-fila">
          <div className="campo angosto">
            <label htmlFor={`${id}-monto`}>Monto</label>
            <input id={`${id}-monto`} name="amount" inputMode="decimal" required />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-medio`}>Medio</label>
            <select id={`${id}-medio`} name="method" defaultValue="transfer">
              {(Object.entries(PAYMENT_METHOD_LABEL) as [PaymentMethod, string][]).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-fecha`}>Fecha del pago</label>
            <input id={`${id}-fecha`} name="paidOn" type="date" required defaultValue={max} max={max} />
          </div>
          <div className="campo">
            <label htmlFor={`${id}-ref`}>Comprobante (opcional)</label>
            <input id={`${id}-ref`} name="reference" maxLength={120} placeholder="Número de operación" />
          </div>
        </div>
        <ErrorNote message={form.error} />
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending}>
            {form.pending ? 'Registrando…' : 'Registrar el pago'}
          </button>
        </div>
      </div>
    </form>
  );
}

/** Anular un movimiento: pide el motivo antes de confirmar. */
export function ReverseButton({ communityId, entry }: { communityId: string; entry: LedgerEntry }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className="boton chico secundario" onClick={() => setAsking(true)}>
        Anular
      </button>
    );
  }
  return (
    <form
      className="anular"
      aria-label={`Anular ${entry.concept}`}
      onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get('reason') ?? '');
        void form.run(async () => {
          await api('POST', `/communities/${communityId}/fees/entries/${entry.id}/reverse`, { reason });
          setAsking(false);
          router.refresh();
        });
      }}
    >
      <label htmlFor={`${id}-motivo`}>Motivo</label>
      <input id={`${id}-motivo`} name="reason" required maxLength={500} />
      <span className="acciones">
        <button type="submit" className="boton chico peligro" disabled={form.pending}>
          Sí, anular
        </button>
        <button type="button" className="boton chico secundario" onClick={() => setAsking(false)}>
          No
        </button>
      </span>
      <ErrorNote message={form.error} />
    </form>
  );
}
