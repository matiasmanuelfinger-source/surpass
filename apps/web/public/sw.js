// Trabajador del panel de SurPass: muestra los avisos que llegan con el teléfono bloqueado y, al
// tocarlos, abre la pantalla que corresponde. Además guarda el puesto de guardia para que se pueda
// volver a abrir sin internet: la pantalla del puesto y los archivos del panel, nada más.

// La pantalla del puesto, guardada la última vez que abrió con conexión. Se borra al salir.
const PUESTO = 'surpass-puesto';
// Los archivos del panel (programas, estilos, letras, íconos): no cambian de contenido sin cambiar de nombre.
const ARCHIVOS = 'surpass-archivos-v1';
const GUARD_PAGE = /^\/b\/[^/]+\/guardia\/?$/;
const isAsset = (url) => url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/iconos/');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      const keep = [PUESTO, ARCHIVOS];
      for (const name of await caches.keys()) if (name.startsWith('surpass-') && !keep.includes(name)) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

/** Guarda una respuesta del puesto solo si salió bien y es la pantalla del puesto (no el ingreso). */
async function keepGuardPage(request, response) {
  if (!response.ok || response.redirected || response.type !== 'basic') return;
  const cache = await caches.open(PUESTO);
  await cache.put(new URL(request.url).pathname, response);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ARCHIVOS);
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      })(),
    );
    return;
  }
  // El puesto: primero el servidor, y sin conexión lo último guardado.
  if (request.mode === 'navigate' && GUARD_PAGE.test(url.pathname)) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          await keepGuardPage(request, response.clone());
          return response;
        } catch (err) {
          const cached = await (await caches.open(PUESTO)).match(url.pathname);
          if (cached) return cached;
          throw err;
        }
      })(),
    );
  }
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'guardar-puesto' && typeof data.page === 'string' && GUARD_PAGE.test(data.page)) {
    // La primera vez el trabajador llega tarde: el puesto le pasa su dirección y sus archivos.
    event.waitUntil(
      (async () => {
        const page = new Request(new URL(data.page, self.location.origin).href, { credentials: 'same-origin' });
        await keepGuardPage(page, await fetch(page));
        const cache = await caches.open(ARCHIVOS);
        const used = new Set();
        for (const asset of Array.isArray(data.assets) ? data.assets : []) {
          const url = new URL(asset, self.location.origin);
          if (url.origin !== self.location.origin || !isAsset(url)) continue;
          used.add(url.href);
          if (await cache.match(url.href)) continue;
          const response = await fetch(url.href).catch(() => null);
          if (response && response.ok) await cache.put(url.href, response);
        }
        // Los programas de una versión anterior del panel ya no se usan: se borran.
        if (used.size > 0) {
          for (const old of await cache.keys()) if (!used.has(old.url)) await cache.delete(old);
        }
      })().catch(() => undefined),
    );
  }
  if (data.type === 'olvidar-puesto') event.waitUntil(caches.delete(PUESTO));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'SurPass', {
      body: data.body || '',
      tag: data.tag,
      renotify: Boolean(data.tag),
      // Lo urgente (una consulta, una emergencia) queda en pantalla hasta que lo tocan.
      requireInteraction: data.urgent !== false,
      icon: '/iconos/icono-192.png',
      badge: '/iconos/icono-192.png',
      lang: 'es-AR',
      data: { url: data.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  // Solo pantallas del propio panel.
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of open) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ('navigate' in client) await client.navigate(target.href).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
