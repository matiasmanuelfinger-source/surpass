'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './client';

/**
 * Mantiene al día una consulta de la API volviendo a pedirla cada pocos segundos, para que lo
 * que registra un puesto aparezca en los demás. Con la pestaña oculta no pide nada.
 * `stale` avisa cuando el último pedido falló y lo que se ve puede estar viejo.
 */
export function useLive<T>(path: string | null, initial: T, intervalMs = 2000) {
  const [data, setData] = useState(initial);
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
        setStale(false);
      }
    } catch {
      if (turn === latest.current) setStale(true);
    }
  }, [path]);

  useEffect(() => {
    if (path === null) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [path, intervalMs, refresh]);

  return { data, stale, refresh };
}
