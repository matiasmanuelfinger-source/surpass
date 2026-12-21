import { createHmac } from 'crypto';
import { isIPv4, isIPv6 } from 'net';
import { Database } from '../db/database';

/**
 * Contraseñas mal seguidas que frenan el ingreso de un correo. Cuando se conoce la dirección de
 * red, se cuentan las de esa dirección: el freno no alcanza al dueño que entra desde otra.
 */
export const MAX_FAILED_LOGINS = 5;
/** Intentos fallidos desde una dirección, para cualquier correo, que la frenan. */
export const MAX_FAILED_PER_ADDRESS = 20;
/** Intentos fallidos a un correo desde todas las direcciones juntas que lo frenan para todas. */
export const MAX_FAILED_PER_EMAIL = 50;
/** Minutos que se mira hacia atrás, y que dura el freno. */
export const LOGIN_WINDOW_MINUTES = 15;
export const LOGIN_BLOCKED = `Demasiados intentos fallidos. Esperá ${LOGIN_WINDOW_MINUTES} minutos y probá de nuevo.`;
export const ADDRESS_BLOCKED = `Demasiados intentos fallidos desde esta conexión. Esperá ${LOGIN_WINDOW_MINUTES} minutos y probá de nuevo.`;

/** Encabezado con la dirección de quien pide. Lo escribe el proxy de adelante, pisando lo que venga. */
export const CLIENT_IP_HEADER = 'x-surpass-client-ip';

/** Los 8 grupos de una dirección IPv6 escrita con o sin `::`, o null si no se puede leer. */
function ipv6Groups(address: string): string[] | null {
  const halves = address.toLowerCase().split('::');
  if (halves.length > 2) return null;
  const parts = (half: string) => (half === '' ? [] : half.split(':'));
  const head = parts(halves[0]);
  const tail = halves.length === 2 ? parts(halves[1]) : [];
  // Una IPv4 al final (::ffff:1.2.3.4) ocupa dos grupos.
  const last = tail.length > 0 ? tail : head;
  if (last.length > 0 && isIPv4(last[last.length - 1])) {
    const [a, b, c, d] = last[last.length - 1].split('.').map(Number);
    last.splice(last.length - 1, 1, ((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
  }
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail].map((g) => g.replace(/^0+(?=.)/, ''));
}

/**
 * La dirección con que se cuentan los intentos, o null si no hay una válida. Una IPv6 se cuenta
 * por su red /64, que es lo que recibe una sola conexión de un proveedor; una IPv4 escrita como
 * IPv6 (::ffff:1.2.3.4) vale como la IPv4.
 */
export function loginAddress(raw: string | undefined): string | null {
  const value = raw?.trim() ?? '';
  if (isIPv4(value)) return value;
  if (!isIPv6(value)) return null;
  const groups = ipv6Groups(value.split('%')[0]);
  if (!groups) return null;
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    const n = (g: string) => parseInt(g, 16);
    return [n(groups[6]) >> 8, n(groups[6]) & 255, n(groups[7]) >> 8, n(groups[7]) & 255].join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/** Huella de la dirección, con clave, como la del correo. */
export const addressKey = (address: string, secret: string): string =>
  createHmac('sha256', secret).update(`login-address:${address}`).digest('hex');

/**
 * Huella del correo con el que se intenta ingresar. Lleva clave para que la tabla no sirva para
 * adivinar qué se escribió, que a veces es una contraseña puesta en el campo equivocado.
 */
export const loginKey = (email: string, secret: string): string =>
  createHmac('sha256', secret).update(`login-attempt:${email.trim().toLowerCase()}`).digest('hex');

export type Reservation =
  | { blocked: true; message: string }
  | { blocked: false; reachesLimit: boolean };

/**
 * Anota un intento antes de verificar la contraseña, que tarda a propósito: así mil pedidos a la
 * vez no pasan todos por el control antes de que se cuente el primero. Si el correo (o la
 * dirección) ya juntó el máximo de intentos en la ventana, no anota nada y avisa que está frenado;
 * insistir no alarga la espera.
 *
 * Sin dirección (`addressHash` null) cuenta todos los intentos del correo, como siempre. Con
 * dirección cuenta tres cosas: los del correo desde esa dirección, los de esa dirección para
 * cualquier correo y los del correo desde todas las direcciones, con un tope más alto.
 */
export async function reserveLoginAttempt(db: Database, key: string, addressHash: string | null = null): Promise<Reservation> {
  return db.transaction(async (tx) => {
    // De a un intento por correo y por dirección: el conteo y el alta se hacen sin que otro se
    // meta en el medio. Siempre en este orden (correo, después dirección), así no se traban.
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`login:${key}`]);
    if (addressHash !== null) {
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`login-address:${addressHash}`]);
    }
    await tx.query(`delete from login_attempts where at < now() - interval '1 day'`);
    const { rows } = await tx.query<{ mine: number; email: number; address: number }>(
      `select count(*) filter (where $2::text is null or address_hash = $2)::int as mine,
              count(*)::int as email,
              (select count(*)::int from login_attempts
                where $2::text is not null and address_hash = $2 and at > now() - make_interval(mins => $3)) as address
         from login_attempts
        where email_hash = $1 and at > now() - make_interval(mins => $3)`,
      [key, addressHash, LOGIN_WINDOW_MINUTES],
    );
    const { mine, email, address } = rows[0];
    if (addressHash !== null && address >= MAX_FAILED_PER_ADDRESS) return { blocked: true, message: ADDRESS_BLOCKED };
    if (mine >= MAX_FAILED_LOGINS || (addressHash !== null && email >= MAX_FAILED_PER_EMAIL)) {
      return { blocked: true, message: LOGIN_BLOCKED };
    }
    await tx.query('insert into login_attempts (email_hash, address_hash) values ($1, $2)', [key, addressHash]);
    return { blocked: false, reachesLimit: mine + 1 >= MAX_FAILED_LOGINS };
  });
}

/** Un ingreso correcto pone la cuenta de intentos en cero. */
export async function clearLoginAttempts(db: Database, key: string): Promise<void> {
  await db.query('delete from login_attempts where email_hash = $1', [key]);
}
