import { BAD_CREDENTIALS, digestFetch } from '../digest';
import { DeviceConfig, Driver, ReaderKind } from '../types';

/**
 * Dahua por CGI. El agente se suscribe a los eventos del equipo y los recibe por una conexión que
 * queda abierta (`multipart/x-mixed-replace`); cada parte es texto `Code=...;action=...;data={...}`.
 */

export interface DahuaEvent {
  code: string;
  action: string;
  data: Record<string, unknown>;
}

/** Junta los pedazos que llegan por la conexión y entrega cada aviso entero. */
export class DahuaEventStream {
  private buffer: Buffer = Buffer.alloc(0);

  constructor(
    private readonly boundary: string,
    private readonly onEvent: (e: DahuaEvent) => void,
  ) {}

  push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const marker = Buffer.from(`--${this.boundary}`);
    for (;;) {
      const start = this.buffer.indexOf(marker);
      if (start < 0) return;
      const headerEnd = this.buffer.indexOf('\r\n\r\n', start);
      if (headerEnd < 0) return;
      const headers = this.buffer.subarray(start + marker.length, headerEnd).toString('latin1');
      const length = /content-length:\s*(\d+)/i.exec(headers);
      const bodyStart = headerEnd + 4;
      let bodyEnd: number;
      if (length) {
        // Con el largo, el aviso se entrega apenas llega entero, sin esperar al siguiente.
        bodyEnd = bodyStart + Number(length[1]);
        if (this.buffer.length < bodyEnd) return;
      } else {
        bodyEnd = this.buffer.indexOf(marker, bodyStart);
        if (bodyEnd < 0) return;
      }
      this.parse(this.buffer.subarray(bodyStart, bodyEnd).toString('utf8'));
      this.buffer = this.buffer.subarray(bodyEnd);
    }
  }

  private parse(raw: string): void {
    const body = raw.trim();
    const m = /^Code=([^;]+);action=([^;]+);index=[^;]*(?:;data=([\s\S]*))?$/.exec(body);
    if (!m) return;
    let data: Record<string, unknown> = {};
    if (m[3]) {
      try {
        data = JSON.parse(m[3]);
      } catch {
        data = {};
      }
    }
    this.onEvent({ code: m[1], action: m[2], data });
  }
}

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

/** Qué leyó el equipo, como lo espera SurPass, o null si el aviso no es una lectura útil. */
export function valueFromDahuaEvent(kind: ReaderKind, e: DahuaEvent): string | null {
  if (kind === 'plate_camera') {
    if (e.code !== 'TrafficJunction' || e.action !== 'Pulse') return null;
    const car = e.data.TrafficCar as Record<string, unknown> | undefined;
    const obj = e.data.Object as Record<string, unknown> | undefined;
    const plate = text(car?.PlateNumber) || text(obj?.Text);
    return plate && !/^(unknown|-+)$/i.test(plate) ? plate : null;
  }
  if (e.code !== 'AccessControl' || e.action !== 'Pulse') return null;
  if (e.data.Status !== undefined && Number(e.data.Status) !== 1) return null;
  const v = kind === 'face_terminal' ? text(e.data.UserID) : text(e.data.CardNo);
  return v || null;
}

const base = (d: DeviceConfig) => {
  if (!d.host) throw new Error(`Falta la IP de ${d.name} en Equipos.`);
  return `http://${d.host}:${d.port ?? 80}`;
};

async function cgi(d: DeviceConfig, path: string, init: { method?: string; body?: string } = {}): Promise<void> {
  const res = await digestFetch(base(d) + path, {
    method: init.method ?? 'GET',
    user: d.username ?? 'admin',
    password: d.password,
    headers: init.body ? { 'Content-Type': 'application/json' } : {},
    body: init.body,
    timeoutMs: 10_000,
  });
  const out = (await res.text()).trim();
  if (res.status === 401) throw new Error(BAD_CREDENTIALS);
  if (!res.ok || /^Error/i.test(out)) throw new Error(`${d.name} respondió ${res.status}: ${out.slice(0, 200)}`);
}

export const dahuaDriver: Driver = {
  async open(d) {
    if (d.kind === 'plate_camera') {
      await cgi(d, '/cgi-bin/trafficSnap.cgi?action=openStrobe&channel=1&info.openType=Normal');
    } else {
      await cgi(d, '/cgi-bin/accessControl.cgi?action=openDoor&channel=1&Type=Remote');
    }
  },
  faces: {
    async upsert(d, person, jpeg) {
      // Se quita lo que hubiera y se carga de nuevo: así sirve igual para el alta y para el cambio.
      await cgi(d, `/cgi-bin/AccessUser.cgi?action=removeMulti&UserIDList[0]=${encodeURIComponent(person.documentNumber)}`).catch(
        () => undefined,
      );
      await cgi(d, '/cgi-bin/AccessUser.cgi?action=insertMulti', {
        method: 'POST',
        body: JSON.stringify({
          UserList: [
            {
              UserID: person.documentNumber,
              UserName: person.fullName.slice(0, 32),
              UserType: 0,
              Authority: 2,
              Doors: [0],
              TimeSections: [255],
              ValidFrom: '2020-01-01 00:00:00',
              ValidTo: '2037-12-31 23:59:59',
            },
          ],
        }),
      });
      await cgi(d, '/cgi-bin/AccessFace.cgi?action=insertMulti', {
        method: 'POST',
        body: JSON.stringify({ FaceList: [{ UserID: person.documentNumber, PhotoData: [jpeg.toString('base64')] }] }),
      });
    },
    async remove(d, documentNumber) {
      await cgi(d, `/cgi-bin/AccessUser.cgi?action=removeMulti&UserIDList[0]=${encodeURIComponent(documentNumber)}`);
    },
  },
};

/**
 * Se suscribe a los eventos del equipo y entrega cada lectura. Si la conexión se corta o el equipo
 * no contesta, vuelve a intentar a los `retryMs`. Devuelve cómo cortar.
 */
export function watchDahua(
  d: DeviceConfig,
  onValue: (value: string) => void,
  opts: { retryMs?: number; onError: (message: string) => void },
): () => void {
  const kind = d.kind as ReaderKind;
  const codes = kind === 'plate_camera' ? '[TrafficJunction]' : '[AccessControl]';
  const stop = new AbortController();
  const retryMs = opts.retryMs ?? 5000;

  (async () => {
    while (!stop.signal.aborted) {
      try {
        const res = await digestFetch(`${base(d)}/cgi-bin/eventManager.cgi?action=attach&codes=${codes}&heartbeat=5`, {
          user: d.username ?? 'admin',
          password: d.password,
          signal: stop.signal,
          timeoutMs: 24 * 60 * 60 * 1000,
        });
        if (res.status === 401) throw new Error(BAD_CREDENTIALS);
        if (!res.ok || !res.body) throw new Error(`${d.name} no aceptó la suscripción a eventos (${res.status}).`);
        const boundary = /boundary=([^;]+)/.exec(res.headers.get('content-type') ?? '')?.[1]?.replace(/^"|"$/g, '') ?? 'myboundary';
        const stream = new DahuaEventStream(boundary, (e) => {
          const v = valueFromDahuaEvent(kind, e);
          if (v) onValue(v);
        });
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) stream.push(Buffer.from(chunk));
        if (!stop.signal.aborted) opts.onError(`${d.name} cortó la conexión de eventos; vuelvo a conectar.`);
      } catch (e) {
        if (stop.signal.aborted) return;
        opts.onError((e as Error).message);
      }
      await new Promise((r) => setTimeout(r, retryMs));
    }
  })();

  return () => stop.abort();
}
