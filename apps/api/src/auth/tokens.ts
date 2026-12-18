import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';

/** Duración de la sesión: cubre un turno de guardia completo. */
const ACCESS_TOKEN_TTL = '12h';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lo que dice un token válido: de quién es, qué sesión es y hasta cuándo vale. */
export interface Session {
  userId: string;
  /** Identificador de la sesión. Es lo que se anota al salir para que el token deje de servir. */
  tokenId: string;
  expiresAt: Date;
  /** Versión de las sesiones de la persona cuando se emitió. Si ya no es la vigente, el token no sirve. */
  version: number;
}

export function signAccessToken(userId: string, secret: string, sessionVersion: number): string {
  return jwt.sign({ sub: userId, sv: sessionVersion }, secret, {
    expiresIn: ACCESS_TOKEN_TTL,
    algorithm: 'HS256',
    jwtid: randomUUID(),
  });
}

/**
 * Devuelve la sesión del token, o null si es inválido, está vencido, fue firmado con otro secreto
 * o no trae identificador de sesión (no se podría cerrar).
 */
export function verifyAccessToken(token: string, secret: string): Session | null {
  try {
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (typeof payload !== 'object' || typeof payload.sub !== 'string') return null;
    if (typeof payload.jti !== 'string' || !UUID.test(payload.jti) || typeof payload.exp !== 'number') return null;
    // Un token anterior a las versiones de sesión no la trae: vale como la versión inicial.
    const version = payload.sv === undefined ? 0 : payload.sv;
    if (!Number.isInteger(version)) return null;
    return { userId: payload.sub, tokenId: payload.jti, expiresAt: new Date(payload.exp * 1000), version };
  } catch {
    return null;
  }
}
