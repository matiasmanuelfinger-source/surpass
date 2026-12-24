import { writeAudit } from '../audit/audit';
import { AuthUser } from '../auth/current-user';
import { Tx } from '../db/database';
import { TIME_ZONE } from '../guard/guard-data';

/** Cómo se nombra cada tipo de infracción en el concepto de la multa. */
const FINE_CONCEPT: Record<string, string> = {
  noise: 'ruidos molestos',
  speeding: 'exceso de velocidad',
  pets: 'mascotas sueltas',
  works: 'obra fuera de horario',
  waste: 'residuos',
  parking: 'estacionamiento indebido',
  other: 'otra infracción',
};

/**
 * Pasa una multa resuelta a la cuenta de su UF, en la misma transacción que la resolución.
 * Vence a los 10 días, como una expensa.
 */
export async function chargeFine(
  tx: Tx,
  user: AuthUser,
  communityId: string,
  infractionId: string,
  amount: number,
): Promise<void> {
  const { rows } = await tx.query<{ lotId: string; category: string; day: string }>(
    `select lot_id as "lotId", category, to_char(occurred_at at time zone $2, 'DD/MM/YYYY') as day
       from infractions where id = $1`,
    [infractionId, TIME_ZONE],
  );
  const infraction = rows[0];
  const concept = `Multa: ${FINE_CONCEPT[infraction.category] ?? 'infracción'}, acta del ${infraction.day}`;
  const { rows: made } = await tx.query<{ id: string }>(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, infraction_id, due_date, created_by, created_by_name)
     values ($1, $2, 'fine', $3, $4, $5, (now() at time zone $6)::date + 10, $7, $8) returning id`,
    [communityId, infraction.lotId, amount, concept, infractionId, TIME_ZONE, user.id, user.fullName],
  );
  await writeAudit(tx, {
    actorUserId: user.id,
    communityId,
    action: 'fee.fine',
    entity: 'ledger_entry',
    entityId: made[0].id,
    detail: { entryId: made[0].id, infractionId, lotId: infraction.lotId, amount },
  });
}

/**
 * Pasa el precio de una reserva confirmada a la cuenta de su UF, una sola vez y en la misma
 * transacción que la confirma. Sin precio no hace nada. Vence a los 10 días, como una multa.
 */
export async function chargeBooking(tx: Tx, actorUserId: string, communityId: string, bookingId: string): Promise<void> {
  const { rows } = await tx.query<{ lotId: string; price: number | null; concept: string; charged: boolean }>(
    `select b.lot_id as "lotId", b.price::float8 as price,
            'Reserva: ' || a.name || ', ' || to_char(b.starts_at at time zone $2, 'DD/MM/YYYY') || ' de '
              || to_char(b.starts_at at time zone $2, 'HH24:MI') || ' a ' || to_char(b.ends_at at time zone $2, 'HH24:MI')
              as concept,
            exists (select 1 from ledger_entries e where e.booking_id = b.id) as charged
       from amenity_bookings b join amenities a on a.id = b.amenity_id where b.id = $1`,
    [bookingId, TIME_ZONE],
  );
  const booking = rows[0];
  if (!booking || booking.price === null || booking.charged) return;
  const { rows: made } = await tx.query<{ id: string }>(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, booking_id, due_date, created_by, created_by_name)
     select $1, $2, 'booking', $3, left($4, 200), $5, (now() at time zone $6)::date + 10, u.id, u.full_name
       from users u where u.id = $7
     returning id`,
    [communityId, booking.lotId, booking.price, booking.concept, bookingId, TIME_ZONE, actorUserId],
  );
  await writeAudit(tx, {
    actorUserId,
    communityId,
    action: 'fee.booking',
    entity: 'ledger_entry',
    entityId: made[0].id,
    detail: { entryId: made[0].id, bookingId, lotId: booking.lotId, amount: booking.price },
  });
}

/**
 * Anula el cargo de una reserva que se canceló o se rechazó, si tenía y no estaba anulado. Lo
 * llama quien la cancela, en la misma transacción y con la reserva bloqueada; si dos llegan juntos,
 * la base deja una sola anulación (`reverses_id` es único).
 */
export async function refundBooking(
  tx: Tx,
  actorUserId: string,
  communityId: string,
  bookingId: string,
  reason: string,
  keptPercent = 0,
): Promise<void> {
  const { rows } = await tx.query<{ id: string; lotId: string; amount: number; concept: string }>(
    `select e.id, e.lot_id as "lotId", e.amount::float8 as amount, e.concept from ledger_entries e
      where e.booking_id = $1 and not exists (select 1 from ledger_entries r where r.reverses_id = e.id)`,
    [bookingId],
  );
  const charge = rows[0];
  if (!charge) return;
  // Con una parte que queda (cancelar tarde con porcentaje), se devuelve el resto, en centavos.
  const back = keptPercent > 0 ? Math.round(charge.amount * (100 - keptPercent)) / 100 : charge.amount;
  const concept = keptPercent > 0 ? `Devolución del ${100 - keptPercent} %: ${charge.concept}` : `Anulación: ${charge.concept}`;
  const { rows: made } = await tx.query<{ id: string }>(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, reverses_id, reason, created_by, created_by_name)
     select $1, $2, 'reversal', $3, left($4, 200), $5, left($6, 500), u.id, u.full_name from users u where u.id = $7
     returning id`,
    [communityId, charge.lotId, -back, concept, charge.id, reason, actorUserId],
  );
  await writeAudit(tx, {
    actorUserId,
    communityId,
    action: 'fee.reverse',
    entity: 'ledger_entry',
    entityId: charge.id,
    detail: { entryId: charge.id, reversalId: made[0].id, lotId: charge.lotId, amount: back, reason },
  });
}
