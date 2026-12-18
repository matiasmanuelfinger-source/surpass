import jwt from 'jsonwebtoken';

/** Duración de la sesión: cubre un turno de guardia completo. */
const ACCESS_TOKEN_TTL = '12h';

export function signAccessToken(userId: string, secret: string): string {
  return jwt.sign({ sub: userId }, secret, { expiresIn: ACCESS_TOKEN_TTL, algorithm: 'HS256' });
}

/** Devuelve el id del usuario, o null si el token es inválido, está vencido o fue firmado con otro secreto. */
export function verifyAccessToken(token: string, secret: string): string | null {
  try {
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}
