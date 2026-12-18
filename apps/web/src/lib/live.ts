'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './client';

/**
 * Mantiene al día una consulta de la API volviendo a pedirla cada pocos segundos, para que lo
 * que registra un puesto aparezca en los demás. Con la pestaña oculta no pide nada, y al volver
 * a mirarla pide en el momento. `stale` avisa cuando el último pedido falló y lo que se ve puede
 * estar viejo; `at` es el momento del último dato recibido, para las cuentas regresivas.
 * Con `immediate` pide apenas se monta, sin esperar el primer intervalo.
 */
export function useLive<T>(path: string | null, initial: T, intervalMs = 2000, { immediate = false } = {}) {
  const [data, setData] = useState(initial);
  const [at, setAt] = useState(() => Date.now());
  const [stale, setStale] = useState(false);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (path === null) return;
    const turn = ++latest.current;
    try {
      const next = await api<T>('GET', path);
      // Si mientras tanto salió un pedido más nuevo, esta respuesta ya no cuenta.
      if (turn === latest.current) {
        setData(next);
        setAt(Date.now());
        setStale(false);
      }
    } catch {
      if (turn === latest.current) setStale(true);
    }
  }, [path]);

  useEffect(() => {
    if (path === null) return;
    if (immediate) void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, intervalMs);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path, intervalMs, immediate, refresh]);

  return { data, stale, at, refresh };
}

/** La hora del navegador, renovada cada segundo: mueve las cuentas regresivas entre un pedido y otro. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
