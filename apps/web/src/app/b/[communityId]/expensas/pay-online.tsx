'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMoney, onlinePaymentText, parseMoney } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { OnlineProvider, PaymentIntent } from '@/lib/types';

/**
 * El vecino paga el saldo de su UF, o una parte: va a Mercado Pago (o al pago simulado) y vuelve.
 */
export function PayButton({
  communityId,
  lotId,
  balance,
  provider,
}: {
  communityId: string;
  lotId: string;
  balance: number;
  provider: OnlineProvider;
}) {
  const id = useId();
  const pay = useSubmit();
  const [partial, setPartial] = useState(false);
  const [typed, setTyped] = useState('');
  const amount = parseMoney(typed);
  const where = provider === 'mercadopago' ? ' con Mercado Pago' : ' (simulado)';

  function start(part: number | null) {
    void pay.run(async () => {
      const made = await api<{ checkoutUrl: string }>('POST', `/communities/${communityId}/fees/checkout`, {
        lotId,
        returnTo: window.location.origin,
        ...(part === null ? {} : { amount: part }),
      });
      window.location.assign(made.checkoutUrl);
    });
  }

  return (
    <div className="pagar-en-linea">
      <div className="pagar-botones">
        <button type="button" className="boton" onClick={() => start(null)} disabled={pay.pending}>
          {pay.pending ? 'Preparando el pago…' : `Pagar ${formatMoney(balance)}${where}`}
        </button>
        {!partial && (
          <button type="button" className="boton secundario" onClick={() => setPartial(true)} disabled={pay.pending}>
            Pagar una parte
          </button>
        )}
      </div>
      {partial && (
        <form
          className="pagar-una-parte"
          aria-label="Pagar una parte del saldo"
          onSubmit={(event) => {
            event.preventDefault();
            if (amount !== null) start(amount);
          }}
        >
          <div className="pagar-una-parte-fila">
            <div className="campo">
              <label htmlFor={`${id}-monto`}>Monto a pagar</label>
              <input
                id={`${id}-monto`}
                inputMode="decimal"
                required
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder="85.000"
                aria-describedby={`${id}-monto-ayuda`}
              />
            </div>
            <button
              type="submit"
              className="boton"
              disabled={pay.pending || !(amount !== null && amount > 0 && amount <= balance)}
            >
              {amount !== null && amount > 0 ? `Pagar ${formatMoney(amount)}${where}` : 'Pagar'}
            </button>
            <button type="button" className="boton secundario" onClick={() => setPartial(false)}>
              No, pagar todo
            </button>
          </div>
          <small id={`${id}-monto-ayuda`} className="apagado">
            Hasta {formatMoney(balance)}. Lo que quede sigue en tu cuenta.
          </small>
        </form>
      )}
      <ErrorNote message={pay.error} />
    </div>
  );
}

/**
 * Al volver de pagar: el aviso de Mercado Pago puede llegar unos segundos después, así que se
 * pregunta cada 3 segundos hasta que el pago entra, y ahí se actualiza la cuenta.
 */
export function PaymentStatus({ communityId, intentId }: { communityId: string; intentId: string }) {
  const router = useRouter();
  const { data, stale } = useLive<PaymentIntent | null>(
    `/communities/${communityId}/fees/checkout/${intentId}`,
    null,
    3000,
    { immediate: true },
  );
  const refreshed = useRef(false);
  useEffect(() => {
    if (data?.paid && !refreshed.current) {
      refreshed.current = true;
      router.refresh();
    }
  }, [data?.paid, router]);

  if (!data) return stale ? <p className="aviso">No encontramos ese pago.</p> : null;
  return (
    <p className={`aviso ${data.paid ? 'exito' : ''}`} role="status">
      {onlinePaymentText(data)}
    </p>
  );
}
