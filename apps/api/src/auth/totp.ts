import { createHmac, timingSafeEqual } from 'crypto';

/** Segundos que dura cada código. */
export const TOTP_PERIOD = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** El momento (paso de 30 segundos) de una fecha. */
export const stepOf = (date: Date = new Date()): number => Math.floor(date.getTime() / 1000 / TOTP_PERIOD);

/** Código de seis números de una clave en un momento (RFC 6238 con HMAC-SHA1, el de todas las apps). */
export function totpAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * El momento al que corresponde un código escrito, o null si no corresponde. Vale el de ahora y
 * uno de cada lado, por la diferencia de hora entre el teléfono y el servidor.
 */
export function matchingStep(secret: Buffer, typed: string, now: number): number | null {
  const code = typed.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  for (const step of [now - 1, now, now + 1]) {
    if (timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

/** La clave escrita como la piden las apps (base32, sin relleno). */
export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Enlace que lee la app de códigos (en el QR): cuenta, clave y quién emite. */
export function otpauthUrl(email: string, secretBase32: string): string {
  return `otpauth://totp/SurPass:${encodeURIComponent(email)}?secret=${secretBase32}&issuer=SurPass&digits=${DIGITS}&period=${TOTP_PERIOD}`;
}

/** La clave en bytes a partir de como la muestran las apps (base32, sin importar espacios ni mayúsculas). */
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Clave base32 inválida');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
