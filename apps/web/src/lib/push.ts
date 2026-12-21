'use client';

import { api } from '@/lib/client';

/**
 * Avisos con el teléfono bloqueado (Web Push). El navegador del teléfono se suscribe al servicio
 * de avisos de su fabricante (Google, Apple, Mozilla, Microsoft) y la API le manda los avisos
 * cifrados. Lo que se muestra al llegar lo arma `public/sw.js`.
 */

export type PushSupport =
  /** Se pueden activar. */
  | 'ok'
  /** Sin HTTPS el navegador no deja (la PC de pruebas, desde otra computadora). */
  | 'needs-https'
  /** En iPhone, solo con SurPass agregado a la pantalla de inicio. */
  | 'needs-install'
  /** Este navegador no tiene avisos. */
  | 'unsupported';

const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return 'needs-https';
  if (isIos() && !isInstalled()) return 'needs-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return 'ok';
}

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready;
}

/** La suscripción de este navegador, si la hay. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

/** true si este teléfono recibe los avisos de quien ingresó. */
export async function pushEnabled(): Promise<boolean> {
  if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return false;
  const sub = await currentSubscription();
  if (!sub) return false;
  const state = await api<{ subscribed: boolean }>('GET', `/me/push?endpoint=${encodeURIComponent(sub.endpoint)}`);
  return state.subscribed;
}

const fromB64url = (text: string) => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const toB64url = (buffer: ArrayBuffer | null) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer ?? new ArrayBuffer(0))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** Pide permiso, suscribe este navegador y se lo informa a la API. */
export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      'El teléfono no dio permiso para los avisos. Habilitalos para SurPass en los ajustes de notificaciones y probá de nuevo.',
    );
  }
  const reg = await registration();
  const { publicKey } = await api<{ publicKey: string }>('GET', '/me/push');
  let sub = await reg.pushManager.getSubscription();
  // Si la clave del servidor cambió, la suscripción vieja ya no sirve.
  if (sub && toB64url(sub.options.applicationServerKey) !== publicKey) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(publicKey) });
  await api('POST', '/me/push/subscriptions', {
    endpoint: sub.endpoint,
    keys: { p256dh: toB64url(sub.getKey('p256dh')), auth: toB64url(sub.getKey('auth')) },
  });
}

/** Apaga los avisos en este navegador: en la API y en el servicio del fabricante. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('POST', '/me/push/subscriptions/remove', { endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => undefined);
}

/**
 * Al salir: el teléfono deja de recibir avisos de esta cuenta. La API igual deja de mandarlos
 * cuando la sesión se cierra; esto además borra la suscripción del teléfono.
 */
export async function forgetPushOnLogout(): Promise<void> {
  try {
    if (!('serviceWorker' in navigator)) return;
    const sub = await currentSubscription();
    if (sub) await sub.unsubscribe();
  } catch {
    // Salir no depende de esto.
  }
}
