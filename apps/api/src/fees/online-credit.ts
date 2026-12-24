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

/**
 * Anula un pago de Mercado Pago que se devolvió o se contracargó: un movimiento `reversal` que
 * apunta al pago, con el motivo. Una sola vez (`reverses_id` es único). Si el pago nunca entró,
 * no hace nada.
 */
export async function reverseOnlinePayment(tx: Tx, communityId: string, paymentId: string, reason: string): Promise<void> {
  await lock(tx, `mp-payment:${paymentId}`);
  const { rows } = await tx.query<{ id: string; lotId: string; amount: number; concept: string; createdBy: string }>(
    `select e.id, e.lot_id as "lotId", e.amount::float8 as amount, e.concept, e.created_by as "createdBy"
       from ledger_entries e
      where e.external_payment_id = $1 and e.kind = 'payment'
        and not exists (select 1 from ledger_entries r where r.reverses_id = e.id)`,
    [paymentId],
  );
  const payment = rows[0];
  if (!payment) return;
  // Si ya hubo devoluciones parciales, lo que falta vuelve como una devolución más, no como anulación.
  if ((await refundedSoFar(tx, payment.id)) > 0) {
    await refundOnlinePayment(tx, communityId, paymentId, -payment.amount, reason);
    return;
  }
  const { rows: made } = await tx.query<{ id: string }>(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, reverses_id, reason, created_by, created_by_name)
     values ($1, $2, 'reversal', $3, left($4, 200), $5, $6, $7, 'Mercado Pago') returning id`,
    [communityId, payment.lotId, -payment.amount, `Anulación: ${payment.concept}`, payment.id, reason, payment.createdBy],
  );
  await writeAudit(tx, {
    actorUserId: null,
    communityId,
    action: 'fee.reverse',
    entity: 'ledger_entry',
    entityId: payment.id,
    detail: { entryId: payment.id, reversalId: made[0].id, lotId: payment.lotId, amount: payment.amount, reason, paymentId },
  });
}

const centsOf = (amount: number) => Math.round(amount * 100);

async function refundedSoFar(tx: Tx, paymentEntryId: string): Promise<number> {
  const { rows } = await tx.query<{ total: number }>(
    'select coalesce(sum(amount), 0)::float8 as total from ledger_entries where refund_of = $1',
    [paymentEntryId],
  );
  return rows[0].total;
}

/**
 * Devolución de Mercado Pago, entera o en partes: `refundedTotal` es lo que Mercado Pago dice que
 * devolvió en total. Vuelve a sumar a la deuda de la UF solo lo que todavía no se anotó, con un
 * movimiento `refund` que apunta al pago; repetir el aviso no suma nada. Entre todas no pasan el
 * pago. Si el pago nunca entró o se anuló, no hace nada.
 */
export async function refundOnlinePayment(
  tx: Tx,
  communityId: string,
  paymentId: string,
  refundedTotal: number,
  reason = 'Mercado Pago devolvió una parte del pago.',
): Promise<void> {
  await lock(tx, `mp-payment:${paymentId}`);
  const { rows } = await tx.query<{ id: string; lotId: string; amount: number; createdBy: string }>(
    `select e.id, e.lot_id as "lotId", (-e.amount)::float8 as amount, e.created_by as "createdBy"
       from ledger_entries e
      where e.external_payment_id = $1 and e.kind = 'payment'
        and not exists (select 1 from ledger_entries r where r.reverses_id = e.id)`,
    [paymentId],
  );
  const payment = rows[0];
  if (!payment) return;
  const pending = centsOf(Math.min(refundedTotal, payment.amount)) - centsOf(await refundedSoFar(tx, payment.id));
  if (pending <= 0) return;
  const amount = pending / 100;
  const { rows: made } = await tx.query<{ id: string }>(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, refund_of, reason, created_by, created_by_name)
     values ($1, $2, 'refund', $3, $4, $5, $6, $7, 'Mercado Pago') returning id`,
    [communityId, payment.lotId, amount, `Devolución de Mercado Pago del pago ${paymentId}`, payment.id, reason, payment.createdBy],
  );
  await writeAudit(tx, {
    actorUserId: null,
    communityId,
    action: 'fee.online_refund',
    entity: 'ledger_entry',
    entityId: made[0].id,
    detail: { entryId: made[0].id, lotId: payment.lotId, amount, paymentId, reason },
  });
}
