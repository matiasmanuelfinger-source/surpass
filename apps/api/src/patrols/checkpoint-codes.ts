import { createHmac, hkdfSync } from 'crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PREFIX = 'PC';
const LENGTH = 8;

/**
 * Códigos de los puntos de control de las rondas. Cada uno sale de una clave derivada del
 * secreto del servidor, del punto y de su versión: no se guarda nada secreto en la base y, si un
 * código impreso se filtra, la administración pasa el punto a la versión siguiente y reimprime.
 */
export class CheckpointCodes {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'surpass/checkpoint/v1', 32));
  }

  code(checkpointId: string, version: number): string {
    const mac = createHmac('sha256', this.key).update(`${checkpointId}:${version}`).digest();
    // Ocho caracteres de base32 son 40 bits: los primeros cinco bytes del código de autenticación.
    let bits = 0n;
    for (const byte of mac.subarray(0, 5)) bits = (bits << 8n) | BigInt(byte);
    let text = '';
    for (let i = LENGTH - 1; i >= 0; i--) text += BASE32[Number((bits >> BigInt(i * 5)) & 31n)];
    return PREFIX + text;
  }

  /** El código en su forma canónica, o null si lo escrito no tiene forma de código. */
  static normalize(text: string): string | null {
    const clean = text.replace(/[\s-]/g, '').toUpperCase();
    return new RegExp(`^${PREFIX}[A-Z2-7]{${LENGTH}}$`).test(clean) ? clean : null;
  }
}
