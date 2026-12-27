import { createHash, timingSafeEqual } from 'crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import { join } from 'path';
import { dahuaDriver, watchDahua } from './drivers/dahua';
import { hikvisionDriver, valueFromHikvisionEvent } from './drivers/hikvision';
import { pulseShelly } from './drivers/shelly';
import { ZkPush } from './drivers/zkteco';
import { FaceSync } from './faces';
import { SurPass, SurPassError } from './surpass';
import { Command, DeviceConfig, Driver, ReaderKind } from './types';

/**
 * El agente del barrio. Corre en la PC del acceso, al lado de SurPass, y hace de traductor:
 *
 * - Lee las claves de los equipos de un archivo (una por renglón) y baja de SurPass cómo es cada
 *   uno: marca, tipo, IP, usuario y clave del aparato.
 * - Recibe lo que leen las cámaras, faciales y lectores (Hikvision y ZKTeco llaman al agente; a
 *   los Dahua se suscribe el agente) y lo sube a SurPass, que decide.
 * - Pregunta cada segundo si hay órdenes de abrir y se las da al relé Shelly del canal que
 *   corresponde, o al propio equipo si no tiene relé.
 * - Mantiene cargadas las caras de cada facial.
 *
 * Una lectura que no pudo subir en `readRetryWindowMs` se descarta: abrir la barrera un minuto
 * después, con el auto ya ido, es peor que no abrirla (el guardia la ve y decide).
 */
export interface AgentOptions {
  apiUrl: string;
  keysFile: string;
  stateDir: string;
  port: number;
  commandsEveryMs?: number;
  configEveryMs?: number;
  facesEveryMs?: number;
  readRetryWindowMs?: number;
  log?: (message: string) => void;
}

interface Slot {
  key: string;
  config: DeviceConfig | null;
  error: string | null;
  lastRead: { value: string; at: string; result: string } | null;
  stopWatch?: () => void;
  faces?: FaceSync;
  busy: { commands: boolean; faces: boolean };
}

const KIND_NAME: Record<string, string> = {
  plate_camera: 'Cámara de patentes',
  face_terminal: 'Facial',
  tag_reader: 'Lector de TAG',
  barrier_relay: 'Relé de barrera',
};

const DECISION_NAME: Record<string, string> = {
  opened: 'abrió',
  guard: 'quedó para el guardia',
  refused: 'no abrió',
  no_shift: 'no abrió (sin guardia de turno)',
  repeat: 'lectura repetida',
};

/** La parte secreta de la dirección a la que avisa una cámara o un facial Hikvision. */
export function pushToken(key: string): string {
  return createHash('sha256').update(`hikvision-push:${key}`).digest('hex').slice(0, 16);
}

/** Cómo se nombra un equipo del que todavía no se sabe nada: por su id, nunca por la parte secreta. */
const keyLabel = (key: string) => `Equipo ${key.split('.')[2]?.slice(0, 8) ?? 'desconocido'}`;

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function argentinaTime(d = new Date()): string {
  return d.toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour12: false });
}

export class Agent {
  private readonly surpass: SurPass;
  private readonly slots = new Map<string, Slot>();
  private readonly timers: NodeJS.Timeout[] = [];
  private server: http.Server | null = null;
  private keysStamp = '';
  private stopped = false;
  private readonly zk: ZkPush;
  private readonly unknownSerials = new Set<string>();
  private readonly o: Required<Omit<AgentOptions, 'log'>> & { log: (m: string) => void };

  constructor(opts: AgentOptions) {
    this.o = {
      commandsEveryMs: 1000,
      configEveryMs: 5 * 60_000,
      facesEveryMs: 5 * 60_000,
      readRetryWindowMs: 20_000,
      log: (m) => console.log(`[${argentinaTime()}] ${m}`),
      ...opts,
    };
    this.surpass = new SurPass(opts.apiUrl);
    this.zk = new ZkPush({
      devices: () => this.devices(),
      onValue: (d, v) => this.read(d.id, v),
      onUnknown: (serial) => {
        if (this.unknownSerials.has(serial)) return;
        this.unknownSerials.add(serial);
        this.o.log(`Un ZKTeco con número de serie ${serial} llama al agente, pero no figura en Equipos.`);
      },
    });
  }

  get port(): number {
    return (this.server?.address() as AddressInfo).port;
  }

  private devices(): DeviceConfig[] {
    return [...this.slots.values()].flatMap((s) => (s.config ? [s.config] : []));
  }

  private driver(d: DeviceConfig): Driver | null {
    if (d.brand === 'hikvision') return hikvisionDriver;
    if (d.brand === 'dahua') return dahuaDriver;
    if (d.brand === 'zkteco') return this.zk.driver;
    return null;
  }

  async start(): Promise<void> {
    mkdirSync(this.o.stateDir, { recursive: true });
    this.server = http.createServer((req, res) => this.serve(req, res));
    await new Promise<void>((resolve) => this.server!.listen(this.o.port, resolve));
    this.o.log(`Agente del barrio escuchando en el puerto ${this.port}, hablando con ${this.o.apiUrl}.`);
    await this.reloadKeys(true);
    this.every(this.o.commandsEveryMs, () => this.pollCommands());
    this.every(Math.min(this.o.configEveryMs, 10_000), () => this.reloadKeys(false));
    this.every(this.o.configEveryMs, () => this.refreshConfigs());
    this.every(this.o.facesEveryMs, () => this.syncAllFaces());
    void this.syncAllFaces();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    for (const s of this.slots.values()) s.stopWatch?.();
    if (this.server) {
      this.server.closeAllConnections();
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    }
  }

  private every(ms: number, fn: () => unknown): void {
    this.timers.push(setInterval(() => void fn(), ms));
  }

  // ---- Claves y configuración ----

  private readKeys(): string[] {
    if (!existsSync(this.o.keysFile)) return [];
    return readFileSync(this.o.keysFile, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
  }

  private async reloadKeys(force: boolean): Promise<void> {
    const stamp = existsSync(this.o.keysFile) ? `${statSync(this.o.keysFile).mtimeMs}:${statSync(this.o.keysFile).size}` : 'sin archivo';
    if (!force && stamp === this.keysStamp) {
      // Los equipos que todavía no pudieron bajar su configuración vuelven a probar seguido.
      const missing = [...this.slots.values()].filter((s) => !s.config);
      if (missing.length) {
        await Promise.all(missing.map((s) => this.loadConfig(s)));
        this.writeAddresses();
      }
      return;
    }
    this.keysStamp = stamp;
    const keys = this.readKeys();
    for (const [key, slot] of this.slots) {
      if (keys.includes(key)) continue;
      slot.stopWatch?.();
      this.slots.delete(key);
    }
    const added = keys.filter((k) => !this.slots.has(k));
    for (const key of added) this.slots.set(key, { key, config: null, error: null, lastRead: null, busy: { commands: false, faces: false } });
    await Promise.all(added.map((k) => this.loadConfig(this.slots.get(k)!)));
    if (!keys.length) this.o.log(`Todavía no hay equipos: pegá la clave de cada uno en ${this.o.keysFile}.`);
    this.writeAddresses();
  }

  private async refreshConfigs(): Promise<void> {
    await Promise.all([...this.slots.values()].map((s) => this.loadConfig(s)));
    this.writeAddresses();
  }

  private async loadConfig(slot: Slot): Promise<void> {
    try {
      const config = await this.surpass.config(slot.key);
      const changed = JSON.stringify(config) !== JSON.stringify(slot.config);
      slot.config = config;
      slot.error = null;
      if (changed) {
        this.o.log(`${config.name}: ${KIND_NAME[config.kind] ?? config.kind} ${config.brand}${config.host ? ` en ${config.host}` : ''}.`);
        slot.stopWatch?.();
        slot.stopWatch = undefined;
        if (config.brand === 'dahua' && config.kind !== 'barrier_relay') {
          slot.stopWatch = watchDahua(config, (v) => this.read(config.id, v), {
            onError: (m) => {
              slot.error = m;
              this.o.log(m);
            },
          });
        }
        const driver = this.driver(config);
        slot.faces = config.kind === 'face_terminal' && driver?.faces ? new FaceSync(this.surpass, driver, this.o.stateDir, config.id) : undefined;
      }
    } catch (e) {
      const message =
        e instanceof SurPassError && e.status === 401
          ? 'SurPass no aceptó la clave: puede que se haya generado una nueva o que el equipo esté dado de baja.'
          : (e as Error).message;
      if (slot.error !== message) this.o.log(`${slot.config?.name ?? keyLabel(slot.key)}: ${message}`);
      slot.error = message;
    }
  }

  /** Las direcciones que soporte carga en cada equipo Hikvision para que avise al agente. */
  private writeAddresses(): void {
    if (this.stopped || !this.server?.listening) return;
    const lines = [
      'Direcciones para cargar en cada equipo Hikvision (HTTP listening / Alarm host).',
      'En lugar de IP-DE-ESTA-PC va la IP de la PC del acceso en la red de los equipos.',
      `Los ZKTeco se apuntan a IP-DE-ESTA-PC, puerto ${this.port}, y se reconocen por el número de serie.`,
      '',
    ];
    for (const s of this.slots.values()) {
      const d = s.config;
      if (d?.brand !== 'hikvision') continue;
      lines.push(`${d.name}: http://IP-DE-ESTA-PC:${this.port}/hikvision/${d.id}/${pushToken(s.key)}`);
    }
    writeFileSync(join(this.o.stateDir, 'direcciones-para-los-equipos.txt'), lines.join('\r\n') + '\r\n');
  }

  // ---- Lecturas ----

  private read(deviceId: string, value: string): void {
    const slot = [...this.slots.values()].find((s) => s.config?.id === deviceId);
    if (!slot?.config) return;
    const name = slot.config.name;
    const deadline = Date.now() + this.o.readRetryWindowMs;
    const attempt = async (): Promise<void> => {
      try {
        const r = await this.surpass.read(slot.key, value);
        const who = r.fullName ? ` (${r.fullName}${r.lotCode ? `, UF ${r.lotCode}` : ''})` : '';
        slot.lastRead = { value, at: new Date().toISOString(), result: r.decision };
        this.o.log(`${name} leyó ${value}: ${DECISION_NAME[r.decision] ?? r.decision}${who}.`);
      } catch (e) {
        const retry = e instanceof SurPassError && e.retryable && Date.now() < deadline && !this.stopped;
        if (retry) {
          setTimeout(() => void attempt(), 500).unref();
          return;
        }
        slot.error = (e as Error).message;
        this.o.log(`${name} leyó ${value}, pero no se pudo subir a SurPass: ${(e as Error).message}`);
      }
    };
    void attempt();
  }

  // ---- Órdenes de abrir ----

  private async pollCommands(): Promise<void> {
    await Promise.all(
      [...this.slots.values()].map(async (slot) => {
        if (!slot.config || slot.busy.commands) return;
        slot.busy.commands = true;
        try {
          const commands = await this.surpass.commands(slot.key);
          for (const c of commands) await this.execute(slot, c);
        } catch (e) {
          if (e instanceof SurPassError && e.status === 401) slot.error = 'SurPass no aceptó la clave.';
        } finally {
          slot.busy.commands = false;
        }
      }),
    );
  }

  private async execute(slot: Slot, c: Command): Promise<void> {
    const d = slot.config!;
    const barrier = d.channels?.find((ch) => ch.channel === c.channel)?.name ?? (c.channel ? `canal ${c.channel}` : 'barrera');
    const what = d.kind === 'barrier_relay' ? `${barrier} (${d.name})` : d.name;
    try {
      if (d.kind === 'barrier_relay') {
        if (!d.host) throw new Error(`Falta la IP de ${d.name} en Equipos.`);
        await pulseShelly({ host: d.host, port: d.port, password: d.password }, c.channel ?? 1, d.pulseSeconds ?? 1);
      } else {
        const open = this.driver(d)?.open;
        if (!open) throw new Error(`No sé abrir un equipo ${d.brand}.`);
        await open(d, c.channel);
      }
      slot.error = null;
      this.o.log(`Abrí ${what}: ${c.reason}.`);
    } catch (e) {
      slot.error = `No se pudo abrir: ${(e as Error).message}`;
      this.o.log(`No se pudo abrir ${what}: ${(e as Error).message}`);
    }
  }

  // ---- Caras ----

  private async syncAllFaces(): Promise<void> {
    await Promise.all(
      [...this.slots.values()].map(async (slot) => {
        if (!slot.config || !slot.faces || slot.busy.faces) return;
        slot.busy.faces = true;
        try {
          const r = await slot.faces.run(slot.key, slot.config);
          if (r.loaded || r.removed || r.failed) {
            this.o.log(`${slot.config.name}: cargué ${r.loaded}, quité ${r.removed}, fallaron ${r.failed}.`);
          }
          if (r.failed) slot.error = `${r.failed} caras no se pudieron cargar.`;
        } catch (e) {
          slot.error = (e as Error).message;
          this.o.log(`${slot.config.name}: no se pudieron revisar las caras: ${(e as Error).message}`);
        } finally {
          slot.busy.faces = false;
        }
      }),
    );
  }

  // ---- Lo que llega por la red ----

  private serve(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      // Un aviso con fotos ronda los cientos de KB; más de 8 MB no es de un equipo.
      if (size > 8 * 1024 * 1024) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://agente');
      const body = Buffer.concat(chunks);
      const reply = (status: number, text: string, type = 'text/plain; charset=utf-8') => {
        res.writeHead(status, { 'Content-Type': type });
        res.end(text);
      };
      if (url.pathname === '/salud' && req.method === 'GET') return reply(200, JSON.stringify(this.health()), 'application/json');
      if (url.pathname.startsWith('/iclock/')) {
        const r = this.zk.handle({ method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, body });
        return reply(r.status, r.body);
      }
      const hik = /^\/hikvision\/([0-9a-f-]{36})\/([0-9a-f]{16})\/?$/.exec(url.pathname);
      if (hik && req.method === 'POST') {
        const slot = [...this.slots.values()].find((s) => s.config?.id === hik[1] && s.config.brand === 'hikvision');
        if (!slot?.config || !sameText(pushToken(slot.key), hik[2])) return reply(404, 'No existe');
        const value = valueFromHikvisionEvent(slot.config.kind as ReaderKind, {
          contentType: String(req.headers['content-type'] ?? ''),
          body,
          query: url.searchParams,
        });
        if (value) this.read(slot.config.id, value);
        return reply(200, 'OK');
      }
      reply(404, 'No existe');
    });
  }

  private health() {
    const equipos = [...this.slots.values()].map((s) => ({
      nombre: s.config?.name ?? keyLabel(s.key),
      marca: s.config?.brand ?? null,
      tipo: s.config ? KIND_NAME[s.config.kind] : null,
      estado: s.error ? 'error' : 'ok',
      error: s.error,
      ultimaLectura: s.lastRead,
    }));
    return { ok: equipos.every((e) => e.estado === 'ok'), equipos };
  }
}
