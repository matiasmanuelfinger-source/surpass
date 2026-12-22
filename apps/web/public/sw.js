// Trabajador del panel de SurPass: muestra los avisos que llegan con el teléfono bloqueado y, al
// tocarlos, abre la pantalla que corresponde. No guarda nada: el panel sigue funcionando igual.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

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
