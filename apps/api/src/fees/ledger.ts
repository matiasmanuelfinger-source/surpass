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
