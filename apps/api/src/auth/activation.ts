import { createHash, randomBytes } from 'crypto';

/** Horas de validez de un enlace de activación. */
export const ACTIVATION_TTL_HOURS = 72;
/** Largo mínimo de la contraseña que fija una persona al activar su cuenta. */
export const MIN_PASSWORD_LENGTH = 10;

/** Enlace nuevo: 256 bits al azar, en un formato que entra en una dirección web. */
export function newActivationToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Huella con la que se guarda y se busca un enlace. */
export function hashActivationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
