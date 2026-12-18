import { createHmac } from 'crypto';
import { Database } from '../db/database';

/** Contraseñas mal seguidas que frenan el ingreso de un correo. */
export const MAX_FAILED_LOGINS = 5;
/** Minutos que se mira hacia atrás, y que dura el freno. */
export const LOGIN_WINDOW_MINUTES = 15;
export const LOGIN_BLOCKED = `Demasiados intentos fallidos. Esperá ${LOGIN_WINDOW_MINUTES} minutos y probá de nuevo.`;

/**
 * Huella del correo con el que se intenta ingresar. Lleva clave para que la tabla no sirva para
 * adivinar qué se escribió, que a veces es una contraseña puesta en el campo equivocado.
 */
export const loginKey = (email: string, secret: string): string =>
  createHmac('sha256', secret).update(`login-attempt:${email.trim().toLowerCase()}`).digest('hex');

export type Reservation = { blocked: true } | { blocked: false; reachesLimit: boolean };

/**
 * Anota un intento antes de verificar la contraseña, que tarda a propósito: así mil pedidos a la
 * vez no pasan todos por el control antes de que se cuente el primero. Si el correo ya juntó el
 * máximo de intentos en la ventana, no anota nada y avisa que está frenado; insistir no alarga
 * la espera.
 */
export async function reserveLoginAttempt(db: Database, key: string): Promise<Reservation> {
  return db.transaction(async (tx) => {
    // De a un intento por correo: el conteo y el alta se hacen sin que otro se meta en el medio.
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`login:${key}`]);
    await tx.query(`delete from login_attempts where at < now() - interval '1 day'`);
    const { rows } = await tx.query<{ recent: number; id: string | null }>(
      `with recent as (
         select count(*)::int as n from login_attempts
          where email_hash = $1 and at > now() - make_interval(mins => $2)
       ), added as (
         insert into login_attempts (email_hash) select $1 where (select n from recent) < $3 returning id
       )
       select (select n from recent) as recent, (select id::text from added) as id`,
      [key, LOGIN_WINDOW_MINUTES, MAX_FAILED_LOGINS],
    );
    if (rows[0].id === null) return { blocked: true };
    return { blocked: false, reachesLimit: rows[0].recent + 1 >= MAX_FAILED_LOGINS };
  });
}

/** Un ingreso correcto pone la cuenta de intentos en cero. */
export async function clearLoginAttempts(db: Database, key: string): Promise<void> {
  await db.query('delete from login_attempts where email_hash = $1', [key]);
}
