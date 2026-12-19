import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomInt } from 'crypto';
import { SetMetadata } from '@nestjs/common';
import jwt from 'jsonwebtoken';

const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Minutos que hay para escribir el código después de la contraseña. */
const CHALLENGE_TTL = '5m';
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const RECOVERY_CODES = 10;

export const BAD_CODE = 'El código no es válido. Escribí el que muestra la app ahora.';
export const BAD_CHALLENGE = 'Pasaron más de 5 minutos o el ingreso no es válido. Ingresá de nuevo con tu contraseña.';
export const SECOND_FACTOR_REQUIRED = {
  message: 'Tenés que activar el doble factor para seguir.',
  code: 'second_factor_required',
};

export const WITHOUT_SECOND_FACTOR = 'withoutSecondFactor';
/**
 * Marca una ruta que sirve aunque la persona todavía no activó el doble factor que se le exige:
 * ver quién es, salir y activarlo.
 */
export const WithoutSecondFactor = () => SetMetadata(WITHOUT_SECOND_FACTOR, true);

/**
 * Claves del doble factor, derivadas del secreto del servidor: una cifra la clave de la app de
 * cada persona (AES-256-GCM, atada a esa persona) y otra firma el paso intermedio del ingreso,
 * entre la contraseña y el código. Ese paso no se puede usar como sesión: lo firma otra clave.
 * Cambiar JWT_SECRET obliga a todos a activar el doble factor de nuevo.
 */
export class SecondFactorKeys {
  private readonly sealKey: Buffer;
  private readonly challengeKey: Buffer;

  constructor(secret: string) {
    this.sealKey = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'surpass/totp/v1', 32));
    this.challengeKey = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'surpass/login-challenge/v1', 32));
  }

  seal(userId: string, plain: Buffer): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.sealKey, iv);
    cipher.setAAD(Buffer.from(userId));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  /** La clave de la app, o null si no es de esta persona o de esta clave del servidor. */
  open(userId: string, sealed: Buffer): Buffer | null {
    if (sealed.length <= IV_BYTES + TAG_BYTES) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.sealKey, sealed.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(userId));
      decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
    } catch {
      return null;
    }
  }

  /** Paso intermedio: la contraseña estuvo bien, falta el código. Dura 5 minutos. */
  signChallenge(userId: string, sessionVersion: number): string {
    return jwt.sign({ sub: userId, sv: sessionVersion, step: 'second-factor' }, this.challengeKey, {
      expiresIn: CHALLENGE_TTL,
      algorithm: 'HS256',
    });
  }

  verifyChallenge(challenge: string): { userId: string; sessionVersion: number } | null {
    try {
      const payload = jwt.verify(challenge, this.challengeKey, { algorithms: ['HS256'] });
      if (typeof payload !== 'object' || typeof payload.sub !== 'string' || payload.step !== 'second-factor')
        return null;
      if (!Number.isInteger(payload.sv)) return null;
      return { userId: payload.sub, sessionVersion: payload.sv };
    } catch {
      return null;
    }
  }
}

/** Diez códigos de recuperación nuevos, como «k7mq-2xpa». */
export function newRecoveryCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODES) {
    const chars = Array.from({ length: 8 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]);
    codes.add(`${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`);
  }
  return [...codes];
}

/** El código de recuperación escrito, limpio, o null si no tiene esa forma (es de la app). */
export function asRecoveryCode(typed: string): string | null {
  const code = typed.replace(/\s/g, '').toLowerCase();
  return /^[a-z0-9]{4}-[a-z0-9]{4}$/.test(code) ? code : null;
}

/** Huella de un código de recuperación: es lo único que se guarda. */
export const recoveryCodeHash = (code: string): string => createHash('sha256').update(`recovery:${code}`).digest('hex');
