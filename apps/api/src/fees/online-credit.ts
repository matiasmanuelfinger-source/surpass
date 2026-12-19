import { writeAudit } from '../audit/audit';
import { Tx } from '../db/database';
import { TODAY } from '../guard/guard-data';
import { lock } from '../guard/visit-data';

export interface IntentRow {
  id: string;
  lotId: string;
  lotCode: string;
  amount: number;
  provider: 'mercadopago' | 'simulator';
  createdBy: string;
  createdByName: string;
  createdAt: string;
  paid: boolean;
}

export async function intentOf(tx: Tx, intentId: string): Promise<IntentRow | undefined> {
  const { rows } = await tx.query<IntentRow>(
    `select i.id, i.lot_id as "lotId", l.code as "lotCode", i.amount::float8 as amount, i.provider,
            i.created_by as "createdBy", i.created_by_name as "createdByName", i.created_at as "createdAt",
            exists (select 1 from ledger_entries e where e.intent_id = i.id) as paid
       from payment_intents i join lots l on l.id = i.lot_id
      where i.id = $1`,
    [intentId],
  );
  return rows[0];
}

/**
 * Anota en la cuenta de la UF un pago en línea. Un pago de Mercado Pago entra una sola vez, aunque
 * el aviso llegue repetido; si el vecino pagó dos veces el mismo enlace, entran los dos. Un pago
 * simulado entra una sola vez por intención. Devuelve false si ya estaba anotado.
 */
export async function creditIntent(
  tx: Tx,
  communityId: string,
  intentId: string,
  payment: { reference: string; externalPaymentId: string | null; actorUserId: string | null },
): Promise<boolean> {
  await lock(tx, `payment-intent:${intentId}`);
  const intent = await intentOf(tx, intentId);
  if (!intent) return false;
  if (payment.externalPaymentId) {
    const seen = await tx.query('select 1 from ledger_entries where external_payment_id = $1', [
      payment.externalPaymentId,
    ]);
    if (seen.rows[0]) return false;
  } else if (intent.paid) {
    return false;
  }
  const { rows } = await tx.query<{ id: string }>(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, method, reference, paid_on,
                                 intent_id, external_payment_id, created_by, created_by_name)
     values ($1, $2, 'payment', $3, 'Pago en línea', 'mercadopago', $4, ${TODAY}, $5, $6, $7, $8) returning id`,
    [
      communityId,
      intent.lotId,
      -intent.amount,
      payment.reference,
      intentId,
      payment.externalPaymentId,
      intent.createdBy,
      intent.createdByName,
    ],
  );
  await writeAudit(tx, {
    actorUserId: payment.actorUserId,
    communityId,
    action: 'fee.online_payment',
    entity: 'ledger_entry',
    entityId: rows[0].id,
    detail: {
      entryId: rows[0].id,
      intentId,
      lotId: intent.lotId,
      amount: intent.amount,
      paymentId: payment.externalPaymentId,
    },
  });
  return true;
}
