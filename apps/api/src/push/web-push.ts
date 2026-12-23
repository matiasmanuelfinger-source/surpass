import { createCipheriv, createECDH, createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign } from 'crypto';

/**
 * Web Push sin librerías: el cifrado del aviso para un teléfono (RFC 8291, aes128gcm) y la firma
 * con que el servidor se presenta ante el servicio de avisos (VAPID, RFC 8292). La clave del
 * servidor se deriva de `JWT_SECRET`, como las demás: cambiarla obliga a activar de nuevo los avisos.
 */

const b64url = (b: Buffer) => b.toString('base64url');

/** Servicios de avisos de los navegadores. La API no le habla a ninguna otra dirección. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(.+\.)?push\.apple\.com$/, /^.+\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

/** true si son los 65 bytes de una clave pública P-256 válida (un punto de la curva). */
export function isP256PublicKey(key: Buffer): boolean {
  if (key.length !== 65 || key[0] !== 4) return false;
  try {
    createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64url(key.subarray(1, 33)), y: b64url(key.subarray(33)) }, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

export class PushKeys {
  /** Clave pública del servidor, sin comprimir (65 bytes), como la pide `pushManager.subscribe`. */
  readonly publicKey: Buffer;
  private readonly privateKey: ReturnType<typeof createPrivateKey>;

  constructor(secret: string) {
    const d = Buffer.from(hkdfSync('sha256', secret, 'surpass', 'web-push-vapid', 32));
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    this.publicKey = ecdh.getPublicKey();
    this.privateKey = createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        d: b64url(d),
        x: b64url(this.publicKey.subarray(1, 33)),
        y: b64url(this.publicKey.subarray(33)),
      },
      format: 'jwk',
    });
  }

  /** Encabezado Authorization para mandarle un aviso al servicio de `endpoint`. Vale 12 horas. */
  authorization(endpoint: string, subject: string): string {
    const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject };
    const payload = b64url(Buffer.from(JSON.stringify(claims)));
    const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key: this.privateKey, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${header}.${payload}.${b64url(signature)}, k=${b64url(this.publicKey)}`;
  }
}

/** Cifra el aviso para un teléfono, con sus claves (`p256dh`, `auth`). Un solo registro. */
export function encryptPush(plain: Buffer, p256dh: Buffer, auth: Buffer): Buffer {
  const ecdh = createECDH('prime256v1');
  const serverKey = ecdh.generateKeys();
  const shared = ecdh.computeSecret(p256dh);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, serverKey]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, auth, info, 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // El 2 marca el último (y único) registro.
  const body = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096);
  return Buffer.concat([salt, recordSize, Buffer.from([serverKey.length]), serverKey, body]);
}
