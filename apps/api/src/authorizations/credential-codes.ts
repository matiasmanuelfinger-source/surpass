import {
  KeyObject,
  createHmac,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  sign,
  timingSafeEqual,
  verify,
} from 'crypto';

export interface CredentialRef {
  credentialId: string;
  communityId: string;
}

export interface QrPayload extends CredentialRef {
  /** Después de este instante la credencial ya no vale. null si no vence. */
  expiresAt: Date | null;
}

const QR_PREFIX = 'SP1';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ID_BYTES = 16;
const PAYLOAD_BYTES = ID_BYTES * 2 + 4;
const SIGNATURE_BYTES = 64;
const LINK_MAC_BYTES = 12;
/** Encabezado PKCS#8 de una clave privada Ed25519; después van los 32 bytes de la semilla. */
const ED25519_PKCS8_HEADER = Buffer.from('302e020100300506032b657004220420', 'hex');

function toBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(text: string): Buffer | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const uuidToBytes = (id: string): Buffer => Buffer.from(id.replace(/-/g, ''), 'hex');
const bytesToUuid = (bytes: Buffer): string => {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/**
 * Códigos que salen del sistema hacia el invitado: el QR que muestra en el puesto y el enlace de
 * su invitación. Ninguno lleva datos personales.
 *
 * - El QR va firmado con Ed25519: el puesto puede comprobar que lo emitió SurPass solo con la
 *   clave pública, que es lo que va a permitir validar sin conexión en la fase 2. Usa solo
 *   mayúsculas y números porque un lector configurado como teclado cambia los símbolos según el
 *   idioma del teclado.
 * - El enlace lleva un código de autenticación: conocer el identificador de una credencial no
 *   alcanza para abrir la invitación, y no hace falta guardar ningún secreto por invitación.
 *
 * Las dos claves se derivan del secreto del servidor, cada una con su propia etiqueta.
 */
export class CredentialCodes {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  private readonly linkKey: Buffer;

  constructor(secret: string) {
    const derive = (label: string) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), label, 32));
    this.privateKey = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_HEADER, derive('surpass/qr-ed25519/v1')]),
      format: 'der',
      type: 'pkcs8',
    });
    this.publicKey = createPublicKey(this.privateKey);
    this.linkKey = derive('surpass/invitation-link/v1');
  }

  /**
   * ¿Tiene forma de código de SurPass? No dice si es auténtico: eso lo responde `readQr`.
   * Pide un largo mínimo para no confundir una patente o una UF que empiece con SP1.
   */
  static looksLikeQr(text: string): boolean {
    return /^SP1[A-Z2-7]{40,}$/.test(text.trim().toUpperCase());
  }

  /** Clave pública del QR (Ed25519, 32 bytes en base64url, como la `x` de un JWK): con ella el puesto verifica sin conexión. */
  qrPublicKey(): string {
    return this.publicKey.export({ format: 'jwk' }).x as string;
  }

  qrText(payload: QrPayload): string {
    const body = Buffer.alloc(PAYLOAD_BYTES);
    uuidToBytes(payload.credentialId).copy(body, 0);
    uuidToBytes(payload.communityId).copy(body, ID_BYTES);
    body.writeUInt32BE(payload.expiresAt === null ? 0 : Math.floor(payload.expiresAt.getTime() / 1000), ID_BYTES * 2);
    const signature = sign(null, this.signedBytes(body), this.privateKey);
    return QR_PREFIX + toBase32(Buffer.concat([body, signature]));
  }

  /** Datos de un código auténtico, o null si no es un código o la firma no corresponde. */
  readQr(text: string): QrPayload | null {
    const clean = text.trim().toUpperCase();
    if (!CredentialCodes.looksLikeQr(clean)) return null;
    const bytes = fromBase32(clean.slice(QR_PREFIX.length));
    if (!bytes || bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES) return null;
    const body = bytes.subarray(0, PAYLOAD_BYTES);
    if (!verify(null, this.signedBytes(body), this.publicKey, bytes.subarray(PAYLOAD_BYTES))) return null;
    // Dos textos distintos no pueden dar el mismo código: se compara contra la forma canónica.
    if (QR_PREFIX + toBase32(bytes) !== clean) return null;
    const expiry = body.readUInt32BE(ID_BYTES * 2);
    return {
      credentialId: bytesToUuid(body.subarray(0, ID_BYTES)),
      communityId: bytesToUuid(body.subarray(ID_BYTES, ID_BYTES * 2)),
      expiresAt: expiry === 0 ? null : new Date(expiry * 1000),
    };
  }

  linkToken(ref: CredentialRef): string {
    const ids = Buffer.concat([uuidToBytes(ref.communityId), uuidToBytes(ref.credentialId)]);
    return Buffer.concat([ids, this.linkMac(ids)]).toString('base64url');
  }

  readLinkToken(token: string): CredentialRef | null {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(token)) return null;
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.length !== ID_BYTES * 2 + LINK_MAC_BYTES || bytes.toString('base64url') !== token) return null;
    const ids = bytes.subarray(0, ID_BYTES * 2);
    if (!timingSafeEqual(bytes.subarray(ID_BYTES * 2), this.linkMac(ids))) return null;
    return {
      communityId: bytesToUuid(ids.subarray(0, ID_BYTES)),
      credentialId: bytesToUuid(ids.subarray(ID_BYTES)),
    };
  }

  private signedBytes(body: Buffer): Buffer {
    return Buffer.concat([Buffer.from(QR_PREFIX), body]);
  }

  private linkMac(ids: Buffer): Buffer {
    return createHmac('sha256', this.linkKey).update(ids).digest().subarray(0, LINK_MAC_BYTES);
  }
}
