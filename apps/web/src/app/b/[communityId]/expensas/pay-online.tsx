'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMoney, onlinePaymentText } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { OnlineProvider, PaymentIntent } from '@/lib/types';

/** El vecino paga el saldo de su UF: va a Mercado Pago (o al pago simulado) y vuelve. */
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
  const pay = useSubmit();

  function start() {
    void pay.run(async () => {
      const made = await api<{ checkoutUrl: string }>('POST', `/communities/${communityId}/fees/checkout`, {
        lotId,
        returnTo: window.location.origin,
      });
      window.location.assign(made.checkoutUrl);
    });
  }

  return (
    <div className="pagar-en-linea">
      <button type="button" className="boton" onClick={start} disabled={pay.pending}>
        {pay.pending
          ? 'Preparando el pago…'
          : provider === 'mercadopago'
            ? `Pagar ${formatMoney(balance)} con Mercado Pago`
            : `Pagar ${formatMoney(balance)} (simulado)`}
      </button>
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
