import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';

/**
 * El trabajador del panel (public/sw.js): lo que muestra el teléfono cuando llega un aviso y
 * adónde lleva al tocarlo. Se corre en un entorno simulado, como lo correría el navegador.
 */
const SOURCE = readFileSync(join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://surpass.test';

interface Shown {
  title: string;
  options: { body: string; tag?: string; data: { url: string }; icon: string; renotify: boolean; requireInteraction: boolean };
}

function worker(windows: { url: string }[] = []) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const shown: Shown[] = [];
  const opened: string[] = [];
  const focused: string[] = [];
  const navigated: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) => (listeners[type] = fn),
    skipWaiting: () => undefined,
    registration: {
      showNotification: async (title: string, options: Shown['options']) => void shown.push({ title, options }),
    },
    clients: {
      claim: async () => undefined,
      openWindow: async (url: string) => void opened.push(url),
      matchAll: async () =>
        windows.map((w) => ({
          url: w.url,
          focus: async () => void focused.push(w.url),
          navigate: async (url: string) => void navigated.push(url),
        })),
    },
  };
  runInNewContext(SOURCE, { self, URL });

  const dispatch = async (type: string, event: Record<string, unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
  };
  return {
    shown,
    opened,
    focused,
    navigated,
    push: (data: unknown) =>
      dispatch('push', {
        data: data === undefined ? null : { json: () => (typeof data === 'string' ? JSON.parse(data) : data) },
      }),
    click: (url: string) => dispatch('notificationclick', { notification: { close: () => undefined, data: { url } } }),
  };
}

describe('lo que muestra el teléfono al llegar un aviso', () => {
  test('el título, el texto y la etiqueta del aviso, con el ícono de SurPass', async () => {
    const sw = worker();
    await sw.push({ title: 'Consulta de la guardia', body: 'Juan quiere entrar a la UF 7 (Visita).', url: '/b/x/inicio', tag: 'consulta-1' });
    expect(sw.shown).toEqual([
      {
        title: 'Consulta de la guardia',
        options: expect.objectContaining({
          body: 'Juan quiere entrar a la UF 7 (Visita).',
          tag: 'consulta-1',
          renotify: true,
          icon: '/iconos/icono-192.png',
          data: { url: '/b/x/inicio' },
        }),
      },
    ]);
  });

  test('lo urgente queda en pantalla hasta que lo tocan; lo de todos los días se va solo', async () => {
    const sw = worker();
    await sw.push({ title: 'Consulta de la guardia', body: '', url: '/', tag: 'a', urgent: true });
    await sw.push({ title: 'Llegó un paquete', body: '', url: '/', tag: 'b', urgent: false });
    expect(sw.shown.map((s) => s.options.requireInteraction)).toEqual([true, false]);
  });

  test('un aviso que no se puede leer igual se muestra, como de SurPass', async () => {
    const sw = worker();
    await sw.push('{roto');
    await sw.push(undefined);
    expect(sw.shown.map((s) => s.title)).toEqual(['SurPass', 'SurPass']);
  });
});

describe('al tocar el aviso', () => {
  test('sin el panel abierto, lo abre en la pantalla del aviso', async () => {
    const sw = worker();
    await sw.click('/b/x/guardia');
    expect(sw.opened).toEqual([`${ORIGIN}/b/x/guardia`]);
  });

  test('con el panel abierto, lo trae al frente y lo lleva a esa pantalla', async () => {
    const sw = worker([{ url: `${ORIGIN}/b/x/inicio` }]);
    await sw.click('/b/x/emergencia');
    expect(sw.focused).toEqual([`${ORIGIN}/b/x/inicio`]);
    expect(sw.navigated).toEqual([`${ORIGIN}/b/x/emergencia`]);
    expect(sw.opened).toEqual([]);
  });

  test('nunca lleva a otro sitio', async () => {
    const sw = worker();
    await sw.click('https://intruso.example.com/');
    expect(sw.opened).toEqual([]);
  });
});
