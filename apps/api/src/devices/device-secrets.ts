import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Cifra la clave con la que el agente del barrio entra a cada equipo (AES-256-GCM, clave derivada
 * del secreto del servidor). Cada valor va atado a su barrio y a su equipo: copiado a otro, no se
 * descifra. Cambiar JWT_SECRET obliga a cargar de nuevo las claves de los equipos.
 */
export class DeviceSecrets {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'surpass/devices/v1', 32));
  }

  seal(communityId: string, deviceId: string, plain: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`${communityId}/${deviceId}`));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  /** La clave descifrada, o null si no corresponde a este equipo o a esta clave del servidor. */
  open(communityId: string, deviceId: string, sealed: Buffer): string | null {
    if (sealed.length <= IV_BYTES + TAG_BYTES) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, sealed.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(`${communityId}/${deviceId}`));
      decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}
