import { ConflictException } from '@nestjs/common';
import { writeAudit } from '../audit/audit';
import { Database, Tx } from '../db/database';
import { TODAY } from './guard-data';
import { Identity } from './visit-data';
import { samePersonAs } from '../registry/person-merge';

/** El bloqueo `alias` rige hoy: nadie lo levantó y no pasó su fecha de fin. */
export const blockIsActive = (alias: string) =>
  `(not exists (select 1 from block_list_lifts x where x.entry_id = ${alias}.id)
    and (${alias}.valid_until is null or ${alias}.valid_until >= ${TODAY}))`;

/** Lo que el puesto ve de un bloqueo. */
export const GUARD_BLOCK_COLUMNS = `b.id, b.full_name as "fullName", b.document_number as "documentNumber", b.plate,
  b.reason, to_char(b.valid_until, 'YYYY-MM-DD') as "validUntil"`;

/** Bloqueo vigente para quien quiere entrar: por su ficha del padrón, su documento o la patente. */
export async function activeBlockFor(
  tx: Tx,
  who: Identity,
  plate: string | null,
): Promise<{ id: string; reason: string } | null> {
  const { rows } = await tx.query<{ id: string; reason: string }>(
    `select b.id, b.reason from block_list_entries b
      where ${blockIsActive('b')}
        and (($1::uuid is not null and ${samePersonAs('b.person_id', '$1::uuid')})
          or ($2::text is not null and b.document_number = $2)
          or ($3::text is not null and b.plate = $3))
      order by b.created_at desc limit 1`,
    [who.personId, who.documentNumber, plate],
  );
  return rows[0] ?? null;
}

/**
 * Frena un ingreso o una consulta de alguien bloqueado. El intento queda en la auditoría aunque
 * el pedido se deshaga: se anota en una transacción aparte.
 */
export async function refuseIfBlocked(
  db: Database,
  tx: Tx,
  c: { communityId: string; userId: string; lotId: string; who: Identity; plate: string | null },
): Promise<void> {
  const found = await activeBlockFor(tx, c.who, c.plate);
  if (!found) return;
  await db.withCommunity(c.communityId, (audit) =>
    writeAudit(audit, {
      actorUserId: c.userId,
      communityId: c.communityId,
      action: 'block.hit',
      entity: 'block',
      entityId: found.id,
      detail: {
        blockId: found.id,
        lotId: c.lotId,
        fullName: c.who.fullName,
        documentNumber: c.who.documentNumber,
        plate: c.plate,
      },
    }),
  );
  throw new ConflictException({
    code: 'blocked',
    message: `Esta persona tiene prohibido el ingreso al barrio: ${found.reason}. Avisale al jefe de seguridad.`,
  });
}
