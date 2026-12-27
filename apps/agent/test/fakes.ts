import { createHash, randomBytes } from 'crypto';
import { AddressInfo } from 'net';
import http from 'http';

/** Un pedido tal como lo recibió un equipo o SurPass de mentira. */
export interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export type Handler = (req: Seen, res: http.ServerResponse) => unknown;

/** Un servidor HTTP de prueba que anota todo lo que le llega. */
export class FakeServer {
  readonly seen: Seen[] = [];
  private server: http.Server;
  url = '';

  constructor(private handler: Handler) {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', async () => {
        const seen = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks) };
        this.seen.push(seen);
        try {
          await this.handler(seen, res);
        } catch (e) {
          res.statusCode = 500;
          res.end(String(e));
        }
      });
    });
  }

  setHandler(handler: Handler): void {
    this.handler = handler;
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const hash = (algorithm: 'md5' | 'sha256', text: string) => createHash(algorithm).update(text).digest('hex');

/**
 * Exige autenticación digest como los equipos reales: Shelly con SHA-256 y realm propio,
 * Hikvision y Dahua con MD5. Devuelve true si el pedido trae una respuesta correcta; si no,
 * contesta 401 con el desafío.
 */
export function digestGate(
  opts: { user: string; password: string; realm: string; algorithm: 'MD5' | 'SHA-256' },
): (req: Seen, res: http.ServerResponse) => boolean {
  const nonce = randomBytes(8).toString('hex');
  const h = (t: string) => hash(opts.algorithm === 'MD5' ? 'md5' : 'sha256', t);
  return (req, res) => {
    const header = String(req.headers.authorization ?? '');
    if (header.startsWith('Digest ')) {
      const f = Object.fromEntries(
        [...header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map((m) => [m[1], m[2] ?? m[3]]),
      );
      const ha1 = h(`${opts.user}:${opts.realm}:${opts.password}`);
      const ha2 = h(`${req.method}:${f.uri}`);
      const expected = h(`${ha1}:${f.nonce}:${f.nc}:${f.cnonce}:${f.qop}:${ha2}`);
      if (f.username === opts.user && f.nonce === nonce && f.response === expected && f.uri === req.url) return true;
    }
    res.statusCode = 401;
    res.setHeader(
      'WWW-Authenticate',
      `Digest qop="auth", realm="${opts.realm}", nonce="${nonce}", algorithm=${opts.algorithm}`,
    );
    res.end();
    return false;
  };
}

export const json = (res: http.ServerResponse, body: unknown, status = 200) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
};

/** Espera a que se cumpla algo, preguntando cada 20 ms, o falla a los `ms`. */
export async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('No pasó a tiempo');
}
