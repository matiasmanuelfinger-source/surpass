import { Command, DeviceConfig, RosterEntry } from './types';

/** Lo que contestó SurPass cuando no salió bien. */
export class SurPassError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  /** Vale la pena volver a probar: SurPass no estaba o tuvo un problema propio. */
  get retryable(): boolean {
    return this.status === 0 || this.status >= 500 || this.status === 429;
  }
}

export interface ReadResult {
  decision: 'opened' | 'guard' | 'refused' | 'no_shift' | 'repeat';
  reason: string;
  fullName: string | null;
  lotCode: string | null;
}

export interface FaceResult {
  personId: string;
  photoId: string | null;
  result: 'loaded' | 'removed' | 'failed';
  message: string | null;
}

/** Habla con SurPass (`device-agent/*`) con la clave de un equipo. */
export class SurPass {
  constructor(private readonly apiUrl: string) {}

  private async call(key: string, method: string, path: string, body?: unknown): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.apiUrl.replace(/\/+$/, '')}/device-agent/${path}`, {
        method,
        headers: { 'x-device-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new SurPassError(0, `SurPass no contestó (${(e as Error).message}).`);
    }
    if (!res.ok) {
      const text = await res.text();
      let message = text;
      try {
        message = JSON.parse(text).message ?? text;
      } catch {
        // Queda el texto tal cual.
      }
      throw new SurPassError(res.status, `SurPass respondió ${res.status}: ${message}`);
    }
    return res;
  }

  async config(key: string): Promise<DeviceConfig> {
    return (await this.call(key, 'GET', 'config')).json() as Promise<never>;
  }

  async read(key: string, value: string): Promise<ReadResult> {
    return (await this.call(key, 'POST', 'reads', { value })).json() as Promise<never>;
  }

  async commands(key: string): Promise<Command[]> {
    return (await this.call(key, 'GET', 'commands')).json() as Promise<never>;
  }

  async roster(key: string): Promise<RosterEntry[]> {
    return (await this.call(key, 'GET', 'faces')).json() as Promise<never>;
  }

  async photo(key: string, photoId: string): Promise<Buffer> {
    return Buffer.from(await (await this.call(key, 'GET', `faces/${photoId}`)).arrayBuffer());
  }

  async report(key: string, results: FaceResult[]): Promise<void> {
    for (let i = 0; i < results.length; i += 500) {
      await this.call(key, 'POST', 'faces/report', { results: results.slice(i, i + 500) });
    }
  }
}
