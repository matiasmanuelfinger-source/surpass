import { DeviceConfig, Driver, ReaderKind } from '../types';

/**
 * ZKTeco por PUSH (ADMS). Acá el equipo es el que llama al agente: en el equipo se carga como
 * servidor la dirección de esta PC y el puerto del agente. Se lo reconoce por su número de serie,
 * que soporte carga en Equipos. Las órdenes (abrir, cargar caras) quedan en una cola y se le
 * entregan cuando pregunta; el resultado llega aparte y recién ahí la orden termina.
 */

export interface ZkRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Buffer;
}

export interface ZkReply {
  status: number;
  body: string;
}

interface Pending {
  id: number;
  serial: string;
  text: string;
  sent: boolean;
  resolve: () => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export interface ZkOptions {
  devices: () => DeviceConfig[];
  onValue: (device: DeviceConfig, value: string) => void;
  onUnknown: (serial: string) => void;
  now?: () => Date;
  /** Hasta cuándo se espera que el equipo pase a buscar la orden y avise cómo le fue. */
  commandTimeoutMs?: number;
  /** El huso del reloj del equipo: Argentina, sin horario de verano. */
  utcOffsetHours?: number;
}

/** Una marca más vieja que esto la sube el equipo al reconectarse: no abre nada. */
const MAX_AGE_MS = 5 * 60 * 1000;

/** Abrir la puerta 1 (la salida de relé del equipo) por 5 segundos. */
export const ZK_OPEN_DOOR = 'CONTROL DEVICE 01010105';

const oneLine = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim();

export class ZkPush {
  private nextId = 1;
  private pending: Pending[] = [];
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  private readonly offset: number;

  constructor(private readonly opts: ZkOptions) {
    this.now = opts.now ?? (() => new Date());
    this.timeoutMs = opts.commandTimeoutMs ?? 120_000;
    this.offset = opts.utcOffsetHours ?? -3;
  }

  private device(serial: string | null): DeviceConfig | null {
    if (!serial) return null;
    const s = serial.trim().toUpperCase();
    return this.opts.devices().find((d) => d.brand === 'zkteco' && d.serialNumber?.trim().toUpperCase() === s) ?? null;
  }

  /** Una fecha del reloj del equipo, `AAAA-MM-DD HH:MM:SS` en hora de Argentina. */
  private fresh(stamp: string | undefined): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(stamp?.trim() ?? '');
    if (!m) return true;
    const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - this.offset, +m[5], +m[6]);
    return this.now().getTime() - utc <= MAX_AGE_MS;
  }

  handle(req: ZkRequest): ZkReply {
    const serial = req.query.get('SN');
    const device = this.device(serial);
    const path = req.path.replace(/\/+$/, '');
    if (!device) {
      if (serial) this.opts.onUnknown(serial);
      return { status: 200, body: 'OK' };
    }
    if (path === '/iclock/cdata' && req.method === 'GET') return { status: 200, body: this.handshake(serial!) };
    if (path === '/iclock/cdata' && req.method === 'POST') return this.upload(device, req);
    if (path === '/iclock/getrequest') return { status: 200, body: this.deliver(serial!) };
    if (path === '/iclock/devicecmd') {
      this.results(req.body.toString('utf8'));
      return { status: 200, body: 'OK' };
    }
    return { status: 200, body: 'OK' };
  }

  private handshake(serial: string): string {
    return [
      `GET OPTION FROM: ${serial}`,
      'ATTLOGStamp=None',
      'OPERLOGStamp=9999',
      'ATTPHOTOStamp=None',
      'ErrorDelay=30',
      'Delay=2',
      'TransTimes=00:00;14:05',
      'TransInterval=1',
      'TransFlag=TransData AttLog OpLog EnrollUser ChgUser',
      `TimeZone=${this.offset}`,
      'Realtime=1',
      'Encrypt=None',
      'ServerVer=2.4.1',
      'PushProtVer=2.4.1',
    ].join('\n');
  }

  private upload(device: DeviceConfig, req: ZkRequest): ZkReply {
    const table = (req.query.get('table') ?? '').toLowerCase();
    const lines = req.body.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
    const kind = device.kind as ReaderKind;
    if (table === 'attlog') {
      for (const line of lines) {
        const [pin, stamp] = line.split('\t');
        if (pin?.trim() && pin.trim() !== '0' && this.fresh(stamp)) this.opts.onValue(device, pin.trim());
      }
      return { status: 200, body: `OK: ${lines.length}` };
    }
    if (table === 'rtlog') {
      for (const line of lines) {
        const f = Object.fromEntries(line.split('\t').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
        if (!this.fresh(f.time)) continue;
        const value = (kind === 'tag_reader' ? f.cardno : f.pin)?.trim();
        if (value && value !== '0') this.opts.onValue(device, value);
      }
    }
    return { status: 200, body: 'OK' };
  }

  private deliver(serial: string): string {
    const s = serial.trim().toUpperCase();
    const waiting = this.pending.filter((p) => p.serial === s && !p.sent).slice(0, 20);
    if (!waiting.length) return 'OK';
    for (const p of waiting) p.sent = true;
    return waiting.map((p) => `C:${p.id}:${p.text}\n`).join('');
  }

  private results(body: string): void {
    for (const line of body.split(/\r?\n/)) {
      const f = new URLSearchParams(line.trim());
      const id = Number(f.get('ID'));
      const p = this.pending.find((x) => x.id === id);
      if (!p) continue;
      this.finish(p);
      const code = f.get('Return') ?? '';
      if (Number(code) >= 0) p.resolve();
      else p.reject(new Error(`El equipo ZKTeco no pudo hacer «${p.text.split(' ').slice(0, 3).join(' ')}» (código ${code}).`));
    }
  }

  private finish(p: Pending): void {
    clearTimeout(p.timer);
    this.pending = this.pending.filter((x) => x !== p);
  }

  /** Deja una orden para el equipo y espera a que avise cómo le fue. */
  queue(device: DeviceConfig, text: string): Promise<void> {
    const serial = device.serialNumber?.trim().toUpperCase();
    if (!serial) return Promise.reject(new Error(`Falta el número de serie de ${device.name} en Equipos.`));
    return new Promise((resolve, reject) => {
      const p: Pending = {
        id: this.nextId++,
        serial,
        text,
        sent: false,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.finish(p);
          reject(new Error(`${device.name} no pasó a buscar la orden a tiempo: ¿está prendido y apuntando a esta PC?`));
        }, this.timeoutMs),
      };
      p.timer.unref();
      this.pending.push(p);
    });
  }

  open(device: DeviceConfig): Promise<void> {
    return this.queue(device, ZK_OPEN_DOOR);
  }

  readonly driver: Driver = {
    open: (d) => this.open(d),
    faces: {
      upsert: async (d, person, jpeg) => {
        const content = jpeg.toString('base64');
        await Promise.all([
          this.queue(d, `DATA UPDATE USERINFO PIN=${oneLine(person.documentNumber)}\tName=${oneLine(person.fullName).slice(0, 24)}\tPri=0`),
          this.queue(d, `DATA UPDATE BIOPHOTO PIN=${oneLine(person.documentNumber)}\tType=9\tSize=${content.length}\tContent=${content}\tFormat=0`),
        ]);
      },
      remove: (d, documentNumber) => this.queue(d, `DATA DELETE USERINFO PIN=${oneLine(documentNumber)}`),
    },
  };
}
