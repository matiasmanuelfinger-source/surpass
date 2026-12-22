'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from './client';
import {
  OfflinePackage,
  OfflineRecord,
  SyncNote,
  SyncResult,
  afterSync,
  clearOfflineData,
  offlineStore,
  toSyncRecord,
} from './offline';

/** Cada cuánto el puesto renueva los datos para trabajar sin conexión, mientras hay conexión. */
const REFRESH_MS = 30 * 60_000;
/** Al abrir el puesto, datos más nuevos que esto no se vuelven a bajar. */
const FRESH_MS = 10 * 60_000;
/** Si un envío falla con conexión (el servidor arrancando, por ejemplo), cada cuánto se reintenta. */
const RETRY_MS = 15_000;
/** Lo que acepta la API por envío. */
const BATCH = 200;

export interface SyncReport {
  recorded: number;
  flagged: SyncNote[];
  rejected: SyncNote[];
  /** La API no aceptó el envío (no por falta de conexión): lo anotado queda en pendientes. */
  error: string | null;
}

/**
 * Puesto sin internet, del lado del navegador. Guarda los datos del puesto en la computadora,
 * dice si hay conexión con el servidor, anota lo registrado sin conexión y lo sube al volver.
 * `serverLost` lo informa quien ya pregunta al servidor cada pocos segundos (`useLive`).
 */
export function useOfflinePost(communityId: string, serverLost: boolean) {
  const base = `/communities/${communityId}`;
  const [pkg, setPkg] = useState<OfflinePackage | null>(null);
  const [queue, setQueue] = useState<OfflineRecord[]>([]);
  const [browserOnline, setBrowserOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [report, setReport] = useState<SyncReport | null>(null);
  const busy = useRef(false);
  const store = useCallback(() => offlineStore(window.localStorage, communityId), [communityId]);

  useEffect(() => {
    void keepGuardPageOffline();
  }, []);

  useEffect(() => {
    setPkg(store().loadPackage());
    setQueue(store().loadQueue());
    setBrowserOnline(navigator.onLine);
    const on = () => setBrowserOnline(true);
    const off = () => setBrowserOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [store]);

  const connected = browserOnline && !serverLost;

  const download = useCallback(async () => {
    try {
      const fresh = await api<OfflinePackage>('GET', `${base}/guard/offline-package`);
      store().savePackage(fresh);
      setPkg(fresh);
    } catch {
      // Sin conexión o sin turno: se sigue con lo que había.
    }
  }, [base, store]);

  useEffect(() => {
    if (!connected) return;
    const saved = store().loadPackage();
    if (!saved || Date.now() - new Date(saved.generatedAt).getTime() > FRESH_MS) void download();
    const timer = window.setInterval(() => void download(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [connected, download, store]);

  const sync = useCallback(async () => {
    if (busy.current) return;
    const pending = store().loadQueue();
    if (pending.length === 0) return;
    busy.current = true;
    setSyncing(true);
    try {
      const batch = pending.slice(0, BATCH);
      const { results } = await api<{ results: SyncResult[] }>('POST', `${base}/movements/offline`, {
        records: batch.map(toSyncRecord),
      });
      // Se relee por si se anotó algo mientras viajaba el envío.
      const done = afterSync(store().loadQueue(), results);
      store().saveQueue(done.queue);
      setQueue(done.queue);
      setReport((prev) => ({
        recorded: (prev?.recorded ?? 0) + done.recorded,
        flagged: [...(prev?.flagged ?? []), ...done.flagged],
        rejected: [...(prev?.rejected ?? []), ...done.rejected],
        error: null,
      }));
      // Lo que se registró mientras tanto cambia lo que hay que saber sin conexión.
      void download();
    } catch (err) {
      // Sin conexión o con el servidor arrancando se reintenta solo; lo que la API rechaza, se muestra.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        setReport((prev) => ({
          recorded: prev?.recorded ?? 0,
          flagged: prev?.flagged ?? [],
          rejected: prev?.rejected ?? [],
          error: err.message,
        }));
      }
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }, [base, download, store]);

  useEffect(() => {
    if (!connected || queue.length === 0) return;
    void sync();
    const timer = window.setInterval(() => void sync(), RETRY_MS);
    return () => window.clearInterval(timer);
  }, [connected, queue.length, sync]);

  const record = useCallback(
    (item: OfflineRecord) => {
      const next = [...store().loadQueue(), item];
      store().saveQueue(next);
      setQueue(next);
    },
    [store],
  );

  return { pkg, queue, connected, syncing, report, dismissReport: () => setReport(null), record, retry: sync };
}

/** Al salir del sistema no queda en la computadora nada del padrón ni de lo anotado. */
export function forgetOfflineData() {
  try {
    clearOfflineData(window.localStorage);
  } catch {
    // Sin acceso al almacenamiento no hay nada que borrar.
  }
  // La pantalla del puesto guardada para abrir sin internet también se va.
  void window.caches?.delete(GUARD_CACHE).catch(() => undefined);
}

/** Donde `public/sw.js` guarda la pantalla del puesto. */
const GUARD_CACHE = 'surpass-puesto';

/**
 * Deja el puesto listo para volver a abrirse sin internet: registra el trabajador del panel y le
 * pasa la pantalla y los archivos que usa. Solo con HTTPS o en la misma computadora (el navegador
 * no deja otra cosa).
 */
export async function keepGuardPageOffline(): Promise<void> {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js');
    const reg = await navigator.serviceWorker.ready;
    const assets = [
      ...performance.getEntriesByType('resource').map((e) => e.name),
      ...Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]')).map((s) => s.src),
      ...Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"], link[rel="preload"]')).map(
        (l) => l.href,
      ),
    ].filter((u) => new URL(u, location.href).pathname.startsWith('/_next/static/'));
    reg.active?.postMessage({ type: 'guardar-puesto', page: location.pathname, assets: [...new Set(assets)] });
  } catch {
    // Sin trabajador el puesto sigue igual; solo no se vuelve a abrir sin conexión.
  }
}
