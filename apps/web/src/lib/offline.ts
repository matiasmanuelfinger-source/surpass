import type { GuardBlock, GuardBooking, InsideEntry, LinkKind, LookupAuthorization, LookupEventGuest, LookupWorker } from './types';

/**
 * Puesto sin internet. Con el turno abierto, el puesto guarda en la computadora los datos que
 * necesita para decidir sin conexión (el paquete del puesto). Mientras no hay conexión busca ahí y
 * anota lo que registra en una lista de pendientes; al volver la conexión la sube y la API verifica
 * cada registro. Este módulo no habla con la API: busca, cuenta y guarda.
 */

export interface OfflinePerson {
  personId: string;
  fullName: string;
  documentNumber: string | null;
  phone: string | null;
  links: { lotId: string; lotCode: string; kind: LinkKind; resident: boolean }[];
}

/** Invitación con las credenciales de su QR, para reconocerlo sin conexión. */
export interface OfflineAuthorization extends LookupAuthorization {
  credentialIds: string[];
}

export interface OfflinePackage {
  generatedAt: string;
  /** Faltan en un paquete guardado antes de que el puesto verificara la firma del QR. */
  communityId?: string;
  /** Clave pública Ed25519 de los QR (base64url): con ella se verifica la firma sin conexión. */
  qrPublicKey?: string;
  lots: { lotId: string; code: string }[];
  persons: OfflinePerson[];
  vehicles: { plate: string; personId: string; lotId: string | null }[];
  authorizations: OfflineAuthorization[];
  workers: LookupWorker[];
  eventGuests: LookupEventGuest[];
  blocks: (GuardBlock & { personId: string | null })[];
  inside: InsideEntry[];
  /** Reservas confirmadas de acá a 24 horas. Falta en un paquete guardado antes de que existiera. */
  bookings?: GuardBooking[];
}

export type OfflineBasis = 'registry' | 'authorization' | 'work' | 'event' | 'phone';

/** Ingreso anotado sin conexión. `fullName` y `lotCode` son para mostrarlo; no viajan a la API. */
export interface OfflineEntry {
  kind: 'entry';
  clientId: string;
  occurredAt: string;
  fullName: string;
  lotId: string;
  lotCode: string;
  personId?: string;
  visitor?: { fullName: string; documentNumber: string | null };
  plate?: string;
  method: 'manual' | 'dni_scan' | 'qr';
  category?: 'visit' | 'delivery' | 'service';
  basis: OfflineBasis;
  authorizationId?: string;
  workerId?: string;
  eventGuestId?: string;
  answeredByPersonId?: string;
}

/** Salida anotada sin conexión: cierra un ingreso que ya estaba, uno anotado sin conexión o la de un residente. */
export interface OfflineExit {
  kind: 'exit';
  clientId: string;
  occurredAt: string;
  fullName: string;
  entryId?: string;
  entryClientId?: string;
  personId?: string;
  lotId?: string;
}

export type OfflineRecord = OfflineEntry | OfflineExit;

export type SyncStatus = 'recorded' | 'flagged' | 'already' | 'skipped' | 'rejected';
export interface SyncResult {
  clientId: string;
  status: SyncStatus;
  movementId: string | null;
  message: string | null;
}

/** Lo que dice la API de cada registro, para mostrarle al guardia. */
export interface SyncNote {
  fullName: string;
  message: string;
}

// ---- Lectura del DNI ----

export interface DniScan {
  fullName: string;
  documentNumber: string;
  birthDate: string | null;
}

/** Misma lectura que hace la API (apps/api/src/guard/dni-scan.ts), para usarla sin conexión. */
const LAYOUTS: { parts: number[]; surname: number; names: number; document: number; birth: number }[] = [
  { parts: [8, 9], surname: 1, names: 2, document: 4, birth: 6 },
  { parts: [16, 17], surname: 4, names: 5, document: 1, birth: 7 },
];

const SEPARATORS = /[\s.\-]/g;
const compact = (text: string) => text.replace(SEPARATORS, '').toUpperCase();

const titleCase = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');

function parseDate(text: string): string | null {
  const match = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(text.trim());
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const valid = date.getUTCDate() === Number(day) && date.getUTCMonth() === Number(month) - 1;
  return valid ? `${year}-${month}-${day}` : null;
}

export function parseDniScan(text: string): DniScan | null {
  const raw = text.trim();
  const separator = raw.includes('@') ? '@' : '"';
  const parts = raw.split(separator);
  const layout = LAYOUTS.find((l) => l.parts.includes(parts.length));
  if (!layout) return null;
  const documentNumber = compact(parts[layout.document]);
  if (!/^[0-9]{6,9}$/.test(documentNumber)) return null;
  const fullName = titleCase(`${parts[layout.names]} ${parts[layout.surname]}`);
  if (fullName === '') return null;
  return { fullName, documentNumber, birthDate: parseDate(parts[layout.birth]) };
}

// ---- QR de una invitación ----

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Credencial de un QR de SurPass (SP1 + base32), como lo arma la API en `CredentialCodes`. Solo
 * lee la credencial: si el QR es auténtico lo dice `checkQr`.
 */
export function qrCredentialId(text: string): string | null {
  const clean = text.trim().toUpperCase();
  if (!/^SP1[A-Z2-7]{40,}$/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean.slice(3)) {
    value = ((value << 5) | BASE32.indexOf(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    if (bytes.length === 16) break;
  }
  if (bytes.length < 16) return null;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function fromBase32(text: string): Uint8Array<ArrayBuffer> | null {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const digit = BASE32.indexOf(char);
    if (digit < 0) return null;
    value = ((value << 5) | digit) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

const toUuid = (bytes: Uint8Array) => {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/**
 * ¿Lo firmó SurPass para este barrio? Verifica la firma Ed25519 con la clave pública del paquete,
 * sin conexión. `unchecked` si no se puede verificar: un paquete bajado antes de que llevara la
 * clave, o un navegador sin Ed25519. En ese caso el QR se toma como antes y la API lo verifica al
 * subirlo.
 */
export async function checkQr(
  text: string,
  publicKey: string | undefined,
  communityId: string | undefined,
): Promise<'ok' | 'invalid' | 'other_community' | 'unchecked'> {
  if (!publicKey || !communityId) return 'unchecked';
  const clean = text.trim().toUpperCase();
  const bytes = /^SP1[A-Z2-7]{40,}$/.test(clean) ? fromBase32(clean.slice(3)) : null;
  // 16 de la credencial, 16 del barrio, 4 del vencimiento y 64 de la firma.
  if (!bytes || bytes.length !== 100) return 'invalid';
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('raw', fromBase64Url(publicKey), { name: 'Ed25519' }, false, ['verify']);
  } catch {
    return 'unchecked';
  }
  const signed = new Uint8Array(3 + 36);
  signed.set(new TextEncoder().encode('SP1'));
  signed.set(bytes.subarray(0, 36), 3);
  let valid: boolean;
  try {
    valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, bytes.slice(36), signed);
  } catch {
    return 'unchecked';
  }
  if (!valid) return 'invalid';
  return toUuid(bytes.subarray(16, 32)) === communityId ? 'ok' : 'other_community';
}

// ---- Búsqueda ----

export interface OfflineSearch {
  scan: DniScan | null;
  /** `unknown`: tiene forma de QR de SurPass pero no es de ninguna invitación de los datos bajados. */
  qr: 'ok' | 'unknown' | 'invalid' | 'other_community' | null;
  persons: OfflinePerson[];
  authorizations: OfflineAuthorization[];
  workers: LookupWorker[];
  eventGuests: LookupEventGuest[];
  blocks: OfflinePackage['blocks'];
}

/** Sin tildes y en minúsculas, para comparar nombres como los escribe el guardia. */
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Todas las palabras buscadas aparecen en el nombre, en cualquier orden. */
const nameMatches = (name: string, words: string[]) => {
  const folded = fold(name);
  return words.every((word) => folded.includes(word));
};

export function searchOffline(pkg: OfflinePackage, query: string): OfflineSearch {
  const empty: OfflineSearch = {
    scan: null,
    qr: null,
    persons: [],
    authorizations: [],
    workers: [],
    eventGuests: [],
    blocks: [],
  };
  const credentialId = qrCredentialId(query);
  if (credentialId) {
    const authorizations = pkg.authorizations.filter((a) => a.credentialIds.includes(credentialId));
    return { ...empty, qr: authorizations.length > 0 ? 'ok' : 'unknown', authorizations };
  }
  const scan = parseDniScan(query);
  const text = query.trim();
  if (!scan && text.replace(/\s/g, '').length < 2) return empty;

  // UF: "UF 40", "uf40" o el código solo, si es el de una UF.
  const lotCode = /^uf\s*(.+)$/i.exec(text)?.[1].trim() ?? text;
  const lot = scan ? undefined : pkg.lots.find((l) => fold(l.code) === fold(lotCode));
  const key = scan ? scan.documentNumber : compact(text);
  const words = fold(text)
    .split(/\s+/)
    .filter((w) => w !== '');
  const byName = !scan && !/\d/.test(text);

  const sameKey = (value: string | null) => value !== null && compact(value) === key;
  const plateOwners = new Set(pkg.vehicles.filter((v) => sameKey(v.plate)).map((v) => v.personId));

  return {
    scan,
    qr: null,
    persons: pkg.persons.filter(
      (p) =>
        sameKey(p.documentNumber) ||
        plateOwners.has(p.personId) ||
        (lot !== undefined && p.links.some((l) => l.lotId === lot.lotId)) ||
        (byName && nameMatches(p.fullName, words)),
    ),
    authorizations: pkg.authorizations.filter(
      (a) =>
        sameKey(a.guestDocument) ||
        sameKey(a.plate) ||
        a.lotId === lot?.lotId ||
        (byName && nameMatches(a.guestName, words)),
    ),
    workers: pkg.workers.filter(
      (w) => sameKey(w.documentNumber) || w.lotId === lot?.lotId || (byName && nameMatches(w.fullName, words)),
    ),
    eventGuests: pkg.eventGuests.filter(
      (g) => sameKey(g.documentNumber) || g.lotId === lot?.lotId || (byName && nameMatches(g.fullName, words)),
    ),
    blocks: pkg.blocks.filter(
      (b) =>
        sameKey(b.documentNumber) ||
        sameKey(b.plate) ||
        (byName && b.fullName !== '' && nameMatches(b.fullName, words)),
    ),
  };
}

/** Bloqueo vigente (al bajar los datos) para quien quiere entrar. */
export function blockFor(
  pkg: OfflinePackage,
  who: { personId: string | null; documentNumber: string | null; plate: string | null },
) {
  const doc = who.documentNumber ? compact(who.documentNumber) : null;
  const plate = who.plate ? compact(who.plate) : null;
  return (
    pkg.blocks.find(
      (b) =>
        (who.personId !== null && b.personId === who.personId) ||
        (doc !== null && b.documentNumber !== null && compact(b.documentNumber) === doc) ||
        (plate !== null && b.plate !== null && compact(b.plate) === plate),
    ) ?? null
  );
}

// ---- Adentro ----

export interface OfflineInside {
  key: string;
  fullName: string;
  lotCode: string;
  since: string;
  /** Ingreso que ya estaba en la API. */
  entryId?: string;
  /** Ingreso anotado sin conexión, todavía sin subir. */
  entryClientId?: string;
}

/** Quién está adentro: lo que había al bajar los datos, más lo anotado, menos las salidas anotadas. */
export function insideNow(pkg: OfflinePackage, queue: OfflineRecord[]): OfflineInside[] {
  const exits = queue.filter((r): r is OfflineExit => r.kind === 'exit');
  const closedIds = new Set(exits.map((e) => e.entryId).filter(Boolean));
  const closedClients = new Set(exits.map((e) => e.entryClientId).filter(Boolean));
  const before = pkg.inside
    .filter((i) => !closedIds.has(i.entryId))
    .map((i) => ({ key: i.entryId, fullName: i.fullName, lotCode: i.lotCode, since: i.since, entryId: i.entryId }));
  const noted = queue
    .filter((r): r is OfflineEntry => r.kind === 'entry' && r.basis !== 'registry' && !closedClients.has(r.clientId))
    .map((r) => ({
      key: r.clientId,
      fullName: r.fullName,
      lotCode: r.lotCode,
      since: r.occurredAt,
      entryClientId: r.clientId,
    }));
  return [...before, ...noted];
}

/** Las reservas que siguen a esta hora, con su estado: sin conexión no hay quién lo calcule en la API. */
export function bookingsAt(pkg: OfflinePackage, now: Date): GuardBooking[] {
  return (pkg.bookings ?? [])
    .map((b): GuardBooking => ({
      ...b,
      state: now < new Date(b.startsAt) ? 'upcoming' : now < new Date(b.endsAt) ? 'in_use' : 'ended',
    }))
    .filter((b) => b.state !== 'ended');
}

// ---- Lo guardado en la computadora ----

const PREFIX = 'surpass:sin-conexion:';

type KeyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function read<T>(storage: KeyStorage, key: string, valid: (value: unknown) => boolean): T | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? (value as T) : null;
  } catch {
    return null;
  }
}

export function offlineStore(storage: KeyStorage, communityId: string) {
  const packageKey = `${PREFIX}${communityId}:datos`;
  const queueKey = `${PREFIX}${communityId}:pendientes`;
  return {
    loadPackage: () =>
      read<OfflinePackage>(
        storage,
        packageKey,
        (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && 'generatedAt' in v && 'persons' in v,
      ),
    savePackage: (pkg: OfflinePackage) => storage.setItem(packageKey, JSON.stringify(pkg)),
    loadQueue: () => read<OfflineRecord[]>(storage, queueKey, Array.isArray) ?? [],
    saveQueue: (queue: OfflineRecord[]) => storage.setItem(queueKey, JSON.stringify(queue)),
  };
}

/** Al salir del sistema no queda en la computadora nada del padrón ni de lo anotado. */
export function clearOfflineData(storage: KeyStorage) {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

// ---- Subida ----

/** Lo que viaja a la API: sin los datos que el puesto guarda solo para mostrar. */
export function toSyncRecord(record: OfflineRecord): Record<string, unknown> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { fullName, ...rest } = record;
  if (rest.kind === 'entry') {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { lotCode, ...entry } = rest;
    return entry;
  }
  return rest;
}

/** Saca de pendientes lo que la API contestó y arma lo que hay que contarle al guardia. */
export function afterSync(queue: OfflineRecord[], results: SyncResult[]) {
  const byId = new Map(results.map((r) => [r.clientId, r]));
  const flagged: SyncNote[] = [];
  const rejected: SyncNote[] = [];
  let recorded = 0;
  for (const record of queue) {
    const result = byId.get(record.clientId);
    if (!result) continue;
    if (result.status === 'rejected') rejected.push({ fullName: record.fullName, message: result.message ?? '' });
    else recorded++;
    if (result.status === 'flagged') flagged.push({ fullName: record.fullName, message: result.message ?? '' });
  }
  return { queue: queue.filter((r) => !byId.has(r.clientId)), recorded, flagged, rejected };
}

/** UUID v4 con `getRandomValues`, que anda también sin HTTPS (`randomUUID` no). */
export function newClientId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
