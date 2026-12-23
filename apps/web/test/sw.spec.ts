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

/** Respuesta simulada del servidor, con lo que mira el trabajador. */
interface FakeResponse {
  ok: boolean;
  redirected: boolean;
  type: string;
  body: string;
  clone: () => FakeResponse;
}
const reply = (body: string, extra: Partial<FakeResponse> = {}): FakeResponse => {
  const r: FakeResponse = { ok: true, redirected: false, type: 'basic', body, clone: () => ({ ...r }), ...extra };
  return r;
};

function worker(windows: { url: string }[] = []) {
  const listeners: Record<string, (event: unknown) => void> = {};
  /** Lo guardado por el trabajador, por caché y dirección. */
  const stores = new Map<string, Map<string, FakeResponse>>();
  const keyOf = (r: string | { url: string }) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (r: string | { url: string }) => store.get(keyOf(r)),
        put: async (r: string | { url: string }, res: FakeResponse) => void store.set(keyOf(r), res),
        keys: async () => [...store.keys()].map((url) => ({ url })),
        delete: async (r: string | { url: string }) => store.delete(keyOf(r)),
      };
    },
    delete: async (name: string) => stores.delete(name),
    keys: async () => [...stores.keys()],
  };
  /** Lo que contesta el servidor; `null` es sin conexión. */
  const server = new Map<string, FakeResponse | null>();
  const fetched: string[] = [];
  const fetch = async (r: string | { url: string }) => {
    const url = keyOf(r);
    fetched.push(url);
    const res = server.get(url);
    if (res === null || res === undefined) throw new TypeError('Failed to fetch');
    return res;
  };
  class Request {
    url: string;
    constructor(url: string) {
      this.url = url;
    }
  }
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
  runInNewContext(SOURCE, { self, URL, caches, fetch, Request });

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
    server,
    fetched,
    saved: (cache: string, path: string) => stores.get(cache)?.get(new URL(path, ORIGIN).href),
    /** Un pedido del navegador: devuelve lo que respondió el trabajador, o 'navegador' si no se metió. */
    request: async (path: string, mode = 'navigate', method = 'GET') => {
      let answer: Promise<FakeResponse> | null = null;
      listeners.fetch({
        request: { url: new URL(path, ORIGIN).href, mode, method },
        respondWith: (p: Promise<FakeResponse>) => (answer = p),
      });
      return answer === null ? 'navegador' : await answer;
    },
    message: (data: unknown) => dispatch('message', { data }),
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

describe('el puesto se vuelve a abrir sin internet', () => {
  const PAGE = '/b/barrio-1/guardia';

  test('con conexión trae el puesto del servidor y lo guarda', async () => {
    const sw = worker();
    sw.server.set(`${ORIGIN}${PAGE}`, reply('puesto nuevo'));
    expect(await sw.request(PAGE)).toMatchObject({ body: 'puesto nuevo' });
    expect(sw.saved('surpass-puesto', PAGE)).toMatchObject({ body: 'puesto nuevo' });
  });

  test('sin conexión abre lo último guardado', async () => {
    const sw = worker();
    sw.server.set(`${ORIGIN}${PAGE}`, reply('puesto de la mañana'));
    await sw.request(PAGE);
    sw.server.set(`${ORIGIN}${PAGE}`, null);
    expect(await sw.request(PAGE)).toMatchObject({ body: 'puesto de la mañana' });
  });

  test('no guarda la pantalla de ingreso cuando la sesión venció', async () => {
    const sw = worker();
    sw.server.set(`${ORIGIN}${PAGE}`, reply('ingresar', { redirected: true }));
    await sw.request(PAGE);
    expect(sw.saved('surpass-puesto', PAGE)).toBeUndefined();
  });

  test('las demás pantallas y lo que no es leer pasan de largo, sin guardarse', async () => {
    const sw = worker();
    expect(await sw.request('/b/barrio-1/padron')).toBe('navegador');
    expect(await sw.request('/api/backend/communities/x/movements', 'cors')).toBe('navegador');
    expect(await sw.request(PAGE, 'navigate', 'POST')).toBe('navegador');
    expect(await sw.request('https://otro.example.com/b/x/guardia')).toBe('navegador');
  });

  test('los archivos del panel se guardan una vez y después salen de lo guardado', async () => {
    const sw = worker();
    const js = '/_next/static/chunks/main-abc123.js';
    sw.server.set(`${ORIGIN}${js}`, reply('código'));
    await sw.request(js, 'no-cors');
    sw.server.set(`${ORIGIN}${js}`, null);
    expect(await sw.request(js, 'no-cors')).toMatchObject({ body: 'código' });
  });

  test('la primera vez el puesto le pasa su pantalla y sus archivos', async () => {
    const sw = worker();
    const css = '/_next/static/css/app-1.css';
    sw.server.set(`${ORIGIN}${PAGE}`, reply('puesto'));
    sw.server.set(`${ORIGIN}${css}`, reply('estilos'));
    await sw.message({ type: 'guardar-puesto', page: PAGE, assets: [`${ORIGIN}${css}`, 'https://otro.example.com/x.js', '/api/backend/x'] });
    expect(sw.saved('surpass-puesto', PAGE)).toMatchObject({ body: 'puesto' });
    expect(sw.saved('surpass-archivos-v1', css)).toMatchObject({ body: 'estilos' });
    expect(sw.fetched).not.toContain('https://otro.example.com/x.js');
    expect(sw.fetched).not.toContain(`${ORIGIN}/api/backend/x`);
  });

  test('borra los archivos de una versión anterior del panel', async () => {
    const sw = worker();
    const old = '/_next/static/chunks/main-viejo.js';
    const now = '/_next/static/chunks/main-nuevo.js';
    sw.server.set(`${ORIGIN}${old}`, reply('viejo'));
    sw.server.set(`${ORIGIN}${now}`, reply('nuevo'));
    sw.server.set(`${ORIGIN}${PAGE}`, reply('puesto'));
    await sw.request(old, 'no-cors');
    await sw.message({ type: 'guardar-puesto', page: PAGE, assets: [now] });
    expect(sw.saved('surpass-archivos-v1', old)).toBeUndefined();
    expect(sw.saved('surpass-archivos-v1', now)).toMatchObject({ body: 'nuevo' });
  });

  test('solo guarda la pantalla del puesto, aunque le pasen otra', async () => {
    const sw = worker();
    sw.server.set(`${ORIGIN}/b/barrio-1/padron`, reply('padrón'));
    await sw.message({ type: 'guardar-puesto', page: '/b/barrio-1/padron', assets: [] });
    expect(sw.fetched).toEqual([]);
  });

  test('al salir se olvida el puesto guardado', async () => {
    const sw = worker();
    sw.server.set(`${ORIGIN}${PAGE}`, reply('puesto'));
    await sw.request(PAGE);
    await sw.message({ type: 'olvidar-puesto' });
    expect(sw.saved('surpass-puesto', PAGE)).toBeUndefined();
  });
});
