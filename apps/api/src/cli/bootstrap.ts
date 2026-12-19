import { writeAudit } from '../audit/audit';
import { hashPassword } from '../auth/password';
import { PG_UNIQUE_VIOLATION, pgErrorCode } from '../common/http';
import { Database } from '../db/database';

export interface NewSuperAdmin {
  email: string;
  fullName: string;
  password: string;
}

/**
 * Crea el primer usuario de la plataforma. No pisa un usuario existente: si el correo ya está
 * en uso falla, para que este comando nunca sirva para cambiarle la contraseña a alguien.
 */
export async function createSuperAdmin(db: Database, input: NewSuperAdmin): Promise<string> {
  if (input.password.length < 12) throw new Error('La contraseña debe tener al menos 12 caracteres');
  const passwordHash = await hashPassword(input.password);
  try {
    return await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        'insert into users (email, full_name, password_hash) values ($1, $2, $3) returning id',
        [input.email.trim(), input.fullName.trim(), passwordHash],
      );
      await tx.query("insert into role_assignments (user_id, role, scope) values ($1, 'super_admin', 'platform')", [
        rows[0].id,
      ]);
      return rows[0].id;
    });
  } catch (err) {
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new Error(`El usuario ${input.email} ya existe`);
    throw err;
  }
}

/**
 * Quita el doble factor de una cuenta desde el servidor, para quien perdió el teléfono y los
 * códigos de recuperación y no tiene a nadie que se lo quite desde el panel (el super admin).
 * Cierra sus sesiones; al entrar con la contraseña lo vuelve a activar.
 */
export async function resetSecondFactor(db: Database, email: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `update users set totp_secret = null, totp_enabled_at = null, totp_last_step = null,
              session_version = session_version + 1
        where lower(email) = lower($1) returning id`,
      [email.trim()],
    );
    if (!rows[0]) throw new Error(`No hay ninguna cuenta con el correo ${email.trim()}`);
    await tx.query('delete from recovery_codes where user_id = $1', [rows[0].id]);
    await writeAudit(tx, {
      actorUserId: null,
      communityId: null,
      action: 'account.second_factor_reset_cli',
      entity: 'user',
      entityId: rows[0].id,
    });
  });
}
