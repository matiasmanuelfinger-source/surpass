import { Database, Tx } from '../db/database';
import { Session } from './tokens';

/** ¿Esta sesión ya se cerró con "Salir"? */
export async function isRevoked(db: Database, tokenId: string): Promise<boolean> {
  const { rows } = await db.query('select 1 from revoked_sessions where token_id = $1', [tokenId]);
  return rows.length > 0;
}

/**
 * Cierra la sesión: su token deja de servir desde ahora. De paso limpia los cierres de tokens
 * que ya vencieron solos, que es lo único que la base deja borrar.
 */
export async function revokeSession(db: Database, session: Session): Promise<void> {
  await db.query('delete from revoked_sessions where expires_at < now()');
  await db.query('insert into revoked_sessions (token_id, expires_at) values ($1, $2) on conflict (token_id) do nothing', [
    session.tokenId,
    session.expiresAt,
  ]);
}

/** Igual que revokeSession, dentro de una transacción: la sesión se cierra solo si lo demás sale bien. */
export async function revokeSessionIn(tx: Tx, session: Session): Promise<void> {
  await tx.query('insert into revoked_sessions (token_id, expires_at) values ($1, $2) on conflict (token_id) do nothing', [
    session.tokenId,
    session.expiresAt,
  ]);
}
