import { createHash, randomBytes } from 'crypto';

/**
 * Pedidos HTTP con autenticación digest, la que usan Shelly (SHA-256), Hikvision y Dahua (MD5).
 * Primero pregunta sin credenciales; si el equipo contesta 401 con el desafío, repite el pedido
 * con la respuesta calculada. Sin usuario ni clave, el pedido va tal cual.
 */
export interface DigestInit {
  method?: string;
  user?: string | null;
  password?: string | null;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  /** Para el flujo de eventos de Dahua, que no termina nunca: se corta desde afuera. */
  signal?: AbortSignal;
}

export class DeviceUnreachable extends Error {}

const DEFAULT_TIMEOUT_MS = 5000;

function parseChallenge(header: string): Record<string, string> | null {
  if (!/^Digest\s/i.test(header)) return null;
  return Object.fromEntries(
    [...header.replace(/^Digest\s+/i, '').matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map((m) => [
      m[1].toLowerCase(),
      m[2] ?? m[3],
    ]),
  );
}

function authorization(challenge: Record<string, string>, method: string, uri: string, user: string, password: string) {
  const algorithm = (challenge.algorithm ?? 'MD5').toUpperCase();
  const name = algorithm.startsWith('SHA-256') ? 'sha256' : 'md5';
  const h = (text: string) => createHash(name).update(text).digest('hex');
  const ha1 = h(`${user}:${challenge.realm}:${password}`);
  const ha2 = h(`${method}:${uri}`);
  const cnonce = randomBytes(8).toString('hex');
  const nc = '00000001';
  const qop = challenge.qop?.split(',').map((q) => q.trim()).includes('auth') ? 'auth' : null;
  const response = qop ? h(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [
    `username="${user}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${uri}"`,
    `algorithm=${challenge.algorithm ?? 'MD5'}`,
    `response="${response}"`,
    ...(qop ? [`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`] : []),
    ...(challenge.opaque ? [`opaque="${challenge.opaque}"`] : []),
  ];
  return `Digest ${parts.join(', ')}`;
}

async function send(url: string, init: DigestInit, auth?: string): Promise<Response> {
  const timeout = AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    return await fetch(url, {
      method: init.method ?? 'GET',
      headers: { ...(init.headers ?? {}), ...(auth ? { Authorization: auth } : {}) },
      body: init.body as string | undefined,
      signal,
    });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    const host = new URL(url).host;
    throw new DeviceUnreachable(`El equipo ${host} no contestó (${(e as Error).name === 'TimeoutError' ? 'tardó demasiado' : (e as Error).message}).`);
  }
}

export async function digestFetch(url: string, init: DigestInit = {}): Promise<Response> {
  const first = await send(url, init);
  if (first.status !== 401 || !init.user || init.password == null) return first;
  const challenge = parseChallenge(first.headers.get('www-authenticate') ?? '');
  await first.arrayBuffer().catch(() => undefined);
  if (!challenge) return first;
  const u = new URL(url);
  const uri = u.pathname + u.search;
  const second = await send(url, init, authorization(challenge, init.method ?? 'GET', uri, init.user, init.password));
  return second;
}

/** El mensaje de cuando el equipo no acepta el usuario o la clave cargados en Equipos. */
export const BAD_CREDENTIALS = 'El equipo no aceptó el usuario o la clave cargados en Equipos.';
