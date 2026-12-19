import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, formatMoney } from '@/lib/labels';
import type { PaymentIntent } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ApproveSimulated } from './approve';

export const metadata: Metadata = { title: 'Pago simulado' };

/**
 * El cobro simulado, para probar SurPass sin cuenta de Mercado Pago: hace las veces de la
 * pantalla de Mercado Pago. No se mueve plata.
 */
export default async function SimulatedPaymentPage({
  params,
}: {
  params: Promise<{ communityId: string; intentId: string }>;
}) {
  const { communityId, intentId } = await params;
  const community = await getCommunity(communityId);
  if (!can.ownFees(community.actions)) notFound();
  const intent = await apiGet<PaymentIntent>(`/communities/${communityId}/fees/checkout/${intentId}`);
  if (intent.provider !== 'simulator') notFound();

  return (
    <>
      <nav className="miga" aria-label="Estás en">
        <Link href={`/b/${communityId}/expensas`}>Expensas</Link> / Pago simulado
      </nav>
      <div className="encabezado">
        <div>
          <h1>Pago simulado</h1>
          <p>
            Este barrio está probando el cobro en línea: acá iría la pantalla de Mercado Pago. Aprobar el pago no mueve
            plata, pero lo anota en la cuenta como si hubieras pagado.
          </p>
        </div>
      </div>
      <section className="ficha pago-simulado" aria-label="Lo que vas a pagar">
        <dl className="acta-datos">
          <div>
            <dt>Concepto</dt>
            <dd>Expensas de la UF {intent.lotCode}</dd>
          </div>
          <div>
            <dt>Monto</dt>
            <dd className="pago-monto">{formatMoney(intent.amount)}</dd>
          </div>
        </dl>
        {intent.paid ? (
          <p className="aviso exito" role="status">
            Este pago ya entró a la cuenta de la UF {intent.lotCode}.
          </p>
        ) : (
          <ApproveSimulated communityId={communityId} intentId={intentId} />
        )}
      </section>
    </>
  );
}
