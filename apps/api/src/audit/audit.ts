import { Tx } from '../db/database';

export interface AuditEntry {
  /** Usuario que hizo el cambio; null cuando lo hace alguien sin cuenta, como un invitado con su enlace. */
  actorUserId: string | null;
  /** Barrio al que pertenece el hecho; null para acciones de plataforma. */
  communityId: string | null;
  action: string;
  entity: string;
  entityId?: string;
  detail?: Record<string, unknown>;
}

/**
 * Agrega una entrada al registro de auditoría dentro de la misma transacción que el cambio,
 * para que no exista cambio sin registro ni registro sin cambio.
 */
export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.query(
    'insert into audit_log (actor_user_id, community_id, action, entity, entity_id, detail) values ($1, $2, $3, $4, $5, $6)',
    [entry.actorUserId, entry.communityId, entry.action, entry.entity, entry.entityId ?? null, entry.detail ?? {}],
  );
}
