import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { FaceResult, SurPass } from './surpass';
import { DeviceConfig, Driver } from './types';

/**
 * Mantiene cargadas las caras de un facial. SurPass dice quién tiene que estar (con qué foto);
 * el agente recuerda en un archivo a quién ya cargó, con qué foto y con qué DNI, así compara sin
 * pedirle la lista al equipo. Carga lo nuevo o cambiado, quita lo que sobra y le avisa a SurPass
 * cómo le fue con cada uno. Lo que falló no se anota como cargado: se vuelve a intentar la vez
 * siguiente.
 */
interface Loaded {
  photoId: string;
  documentNumber: string;
}

export class FaceSync {
  private readonly file: string;

  constructor(
    private readonly surpass: SurPass,
    private readonly driver: Driver,
    stateDir: string,
    deviceId: string,
  ) {
    mkdirSync(stateDir, { recursive: true });
    this.file = join(stateDir, `caras-${deviceId}.json`);
  }

  private load(): Record<string, Loaded> {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  private save(state: Record<string, Loaded>): void {
    const tmp = `${this.file}.nuevo`;
    writeFileSync(tmp, JSON.stringify(state, null, 1));
    renameSync(tmp, this.file);
  }

  /** Una pasada: devuelve cuántas personas cambió en el equipo. */
  async run(key: string, device: DeviceConfig): Promise<{ loaded: number; removed: number; failed: number }> {
    const faces = this.driver.faces;
    if (!faces) return { loaded: 0, removed: 0, failed: 0 };
    const roster = await this.surpass.roster(key);
    const state = this.load();
    const wanted = new Map(roster.map((r) => [r.personId, r]));
    const results: FaceResult[] = [];
    const fail = (personId: string, photoId: string | null, e: unknown) =>
      results.push({ personId, photoId, result: 'failed', message: String((e as Error).message ?? e).slice(0, 300) });

    for (const [personId, had] of Object.entries(state)) {
      const now = wanted.get(personId);
      if (now && now.documentNumber === had.documentNumber) continue;
      try {
        await faces.remove(device, had.documentNumber);
        delete state[personId];
        if (!now) results.push({ personId, photoId: null, result: 'removed', message: null });
      } catch (e) {
        fail(personId, null, e);
      }
    }
    for (const r of roster) {
      const had = state[r.personId];
      if (had && had.photoId === r.photoId && had.documentNumber === r.documentNumber) continue;
      try {
        const jpeg = await this.surpass.photo(key, r.photoId);
        await faces.upsert(device, { documentNumber: r.documentNumber, fullName: r.fullName }, jpeg);
        state[r.personId] = { photoId: r.photoId, documentNumber: r.documentNumber };
        results.push({ personId: r.personId, photoId: r.photoId, result: 'loaded', message: null });
      } catch (e) {
        fail(r.personId, r.photoId, e);
      }
      this.save(state);
    }
    this.save(state);
    if (results.length) await this.surpass.report(key, results);
    return {
      loaded: results.filter((r) => r.result === 'loaded').length,
      removed: results.filter((r) => r.result === 'removed').length,
      failed: results.filter((r) => r.result === 'failed').length,
    };
  }
}
