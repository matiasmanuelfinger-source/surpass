import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Clave con la que el agente del barrio sube lo que leen los equipos. Lleva el barrio y el equipo
 * a la vista (para abrir el barrio correcto en la base) y un secreto al azar. En la base queda solo
 * la huella: la clave se ve una sola vez, al darla.
 */
const PREFIX = 'sp';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const keyHash = (key: string) => createHash('sha256').update(key).digest('hex');

export function newDeviceKey(communityId: string, deviceId: string): { key: string; hash: string } {
  const key = [PREFIX, communityId, deviceId, randomBytes(24).toString('base64url')].join('.');
  return { key, hash: keyHash(key) };
}

export function parseDeviceKey(key: unknown): { communityId: string; deviceId: string; key: string } | null {
  if (typeof key !== 'string' || key.length > 200) return null;
  const parts = key.split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX || !UUID.test(parts[1]) || !UUID.test(parts[2])) return null;
  return { communityId: parts[1], deviceId: parts[2], key };
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}
