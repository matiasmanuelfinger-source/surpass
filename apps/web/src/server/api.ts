import 'server-only';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import type { Community, Me } from '@/lib/types';
import { SESSION_COOKIE } from './bff';
import { bffConfig } from './config';

/** Quien administra y no activó el doble factor solo puede ir a activarlo. */
async function needsSecondFactor(res: Response): Promise<void> {
  if (res.status !== 403) return;
  const body = (await res.clone().json().catch(() => null)) as { code?: unknown } | null;
  if (body?.code === 'second_factor_required') redirect('/doble-factor');
}

/**
 * Consulta la API desde el servidor del panel con la sesión de quien mira la página.
 * Sin sesión válida manda a ingresar; si la API niega el acceso o no encuentra, muestra "no existe".
 */
export async function apiGet<T>(path: string): Promise<T> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) redirect('/ingresar');
  const res = await fetch(`${bffConfig().apiUrl}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (res.status === 401) redirect('/ingresar');
  await needsSecondFactor(res);
  if (res.status === 400 || res.status === 403 || res.status === 404) notFound();
  if (!res.ok) throw new Error(`La API respondió ${res.status} en ${path}`);
  return (await res.json()) as T;
}

/**
 * Como `apiGet`, para una búsqueda con filtros que escribió la persona: si la API dice que un
 * filtro no vale (400), devuelve su explicación para mostrarla en la pantalla.
 */
export async function apiSearch<T>(path: string): Promise<{ data: T; error: null } | { data: null; error: string }> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) redirect('/ingresar');
  const res = await fetch(`${bffConfig().apiUrl}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (res.status === 401) redirect('/ingresar');
  await needsSecondFactor(res);
  if (res.status === 403 || res.status === 404) notFound();
  if (res.status === 400) {
    const body = (await res.json().catch(() => null)) as { message?: unknown; errors?: { message?: string }[] } | null;
    const fields = (body?.errors ?? []).map((e) => e.message).filter(Boolean);
    const error = fields.length > 0 ? fields.join('. ') : typeof body?.message === 'string' ? body.message : 'Revisá los filtros';
    return { data: null, error: `${error}.`.replace(/\.\.$/, '.') };
  }
  if (!res.ok) throw new Error(`La API respondió ${res.status} en ${path}`);
  return { data: (await res.json()) as T, error: null };
}

/** Se piden una sola vez por página aunque los usen el marco y el contenido. */
export const getMe = cache(() => apiGet<Me>('/me'));
export const getCommunities = cache(() => apiGet<Community[]>('/communities'));

export async function getCommunity(communityId: string): Promise<Community> {
  const community = (await getCommunities()).find((c) => c.id === communityId);
  if (!community) notFound();
  return community;
}

/**
 * Consulta una ruta pública de la API, sin sesión: la usa la página del invitado. Nunca manda la
 * cookie de quien tenga el panel abierto en ese navegador. Devuelve null si la API dice que no existe.
 */
/** La API frenó una ruta pública por demasiados pedidos seguidos (429). */
export class PublicBusyError extends Error {
  constructor() {
    super('La API frenó una ruta pública por demasiados pedidos');
  }
}

export async function publicApiGet<T>(path: string): Promise<T | null> {
  const res = await fetch(`${bffConfig().apiUrl}${path}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (res.status === 429) throw new PublicBusyError();
  if (!res.ok) throw new Error(`La API respondió ${res.status} en una ruta pública`);
  return (await res.json()) as T;
}
