import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Cifra las credenciales de cobro de cada barrio (access token y clave de los avisos de Mercado
 * Pago) con AES-256-GCM. La clave se deriva del secreto del servidor, así la base sola no alcanza
 * para leerlas. Cada valor va atado a su barrio: copiado a otro barrio, no se descifra.
 * Cambiar JWT_SECRET obliga a cargar de nuevo las credenciales.
 */
export class PaymentSecrets {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'surpass/payments/v1', 32));
  }

  seal(communityId: string, plain: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(communityId));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  /** El valor descifrado, o null si no corresponde a este barrio o a esta clave del servidor. */
  open(communityId: string, sealed: Buffer): string | null {
    if (sealed.length <= IV_BYTES + TAG_BYTES) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, sealed.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(communityId));
      decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}
