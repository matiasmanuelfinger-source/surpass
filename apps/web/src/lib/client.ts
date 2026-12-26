'use client';

import { useCallback, useState } from 'react';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail: unknown,
  ) {
    super(message);
  }
}

export function messageOf(status: number, body: unknown): string {
  const b = (body ?? {}) as { message?: unknown; errors?: { field?: string; message?: string }[] };
  const base = typeof b.message === 'string' ? b.message : Array.isArray(b.message) ? b.message.join('. ') : null;
  if (Array.isArray(b.errors) && b.errors.length > 0 && b.errors.every((e) => 'field' in e)) {
    // Los mensajes de la API ya dicen qué falta; el nombre del campo es del código, no del vecino.
    return b.errors
      .map((e) => String(e.message ?? '').trim())
      .filter(Boolean)
      .map((m) => (/[.!?]$/.test(m) ? m : `${m}.`))
      .join(' ');
  }
  if (base) return base;
  if (status === 403) return 'No tenés permiso para hacer esto.';
  return 'No se pudo completar la operación. Probá de nuevo.';
}

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'No hay conexión con el servidor. Revisá tu internet y probá de nuevo.', null);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, messageOf(res.status, data), data);
  return data as T;
}

/** Pedido a la API de SurPass a través del panel. Si la sesión venció, lleva a ingresar. */
export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  try {
    return await send<T>(`/api/backend${path}`, method, body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) window.location.assign('/ingresar');
    if (err instanceof ApiError && err.status === 403 && (err.detail as { code?: unknown } | null)?.code === 'second_factor_required') {
      window.location.assign('/doble-factor');
    }
    throw err;
  }
}

/** Pedido a una ruta propia del panel (ingreso, activación). */
export const panel = <T,>(method: 'POST' | 'DELETE', path: string, body?: unknown) => send<T>(path, method, body);

/** Lleva el estado de un envío: en curso y mensaje de error. */
export function useSubmit() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la operación.');
    } finally {
      setPending(false);
    }
  }, []);
  return { pending, error, run, setError };
}
