import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { createECDH, randomBytes } from 'crypto';
import { Pool } from 'pg';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de los avisos con el teléfono bloqueado: la vecina ve la invitación a activarlos,
 * los activa desde su teléfono y los apaga desde Mi cuenta. El guardia también la ve, para las
 * emergencias. Lo que muestra el teléfono al llegar un aviso se prueba en test/sw.spec.ts.
 *
 * El servicio de avisos del navegador (el de Google, en Chromium) no se alcanza desde las
 * pruebas: el teléfono se suscribe a uno simulado, con claves de verdad.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const ANA = { name: 'Ana Avisos', email: 'ana.telefono@example.com' };
const GINO = { name: 'Gino Avisos', email: 'gino.telefono@example.com' };
const JUANA = { name: 'Juana Jefa', email: 'juana.telefono@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 844 };

let communityId = '';
let ana: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/**
 * El servicio de avisos simulado: `pushManager.subscribe` devuelve una suscripción con claves
 * P-256 de verdad (las acepta la API) y la recuerda, como el navegador.
 */
function fakePushService(context: BrowserContext) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = { p256dh: ecdh.getPublicKey().toString('base64'), auth: randomBytes(16).toString('base64') };
  return context.addInitScript((k) => {
    // Chromium sin ventana dice siempre que los avisos están bloqueados: se simula el permiso.
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
    const STORE = 'e2e-suscripcion';
    const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
    const make = (endpoint: string, serverKey: string) => ({
      endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: bytes(serverKey) },
      getKey: (name: 'p256dh' | 'auth') => bytes(k[name]),
      unsubscribe: async () => {
        localStorage.removeItem(STORE);
        return true;
      },
      toJSON: () => ({ endpoint }),
    });
    PushManager.prototype.getSubscription = async function () {
      const saved = localStorage.getItem(STORE);
      if (!saved) return null;
      const { endpoint, serverKey } = JSON.parse(saved);
      return make(endpoint, serverKey) as unknown as PushSubscription;
    };
    PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
      const raw = new Uint8Array(options?.applicationServerKey as ArrayBuffer);
      const serverKey = btoa(String.fromCharCode(...raw));
      const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(STORE, JSON.stringify({ endpoint, serverKey }));
      return make(endpoint, serverKey) as unknown as PushSubscription;
    };
  }, keys);
}

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  await page.waitForURL(/\/b\//);
}

async function phoneSession(browser: Browser, email: string) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    viewport: PHONE,
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  await context.grantPermissions(['notifications'], { origin: test.info().project.use.baseURL });
  await fakePushService(context);
  const page = await context.newPage();
  await login(page, email);
  return { context, page };
}

/** Las suscripciones que la API tiene de esa persona. */
async function mutedOf(email: string): Promise<string[]> {
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    const { rows } = await pool.query(
      `select m.topic from push_muted_topics m join users u on u.id = m.user_id where u.email = $1 order by m.topic`,
      [email],
    );
    return rows.map((r) => r.topic);
  } finally {
    await pool.end();
  }
}

async function subscriptionsOf(email: string): Promise<string[]> {
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    const { rows } = await pool.query(
      `select s.endpoint from push_subscriptions s join users u on u.id = s.user_id where u.email = $1`,
      [email],
    );
    return rows.map((r) => r.endpoint);
  } finally {
    await pool.end();
  }
}

async function seed(api: APIRequestContext) {
  const auth = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers: auth })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };
  communityId = (await post('/communities', { name: 'Solar de los Avisos' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;telefono', '7;Ana Avisos;30.777.111;propietario;11 5555-7777'].join('\n'),
  });
  const person = (await get(`${base}/persons?search=${encodeURIComponent(ANA.name)}`))[0];
  const access = await post(`${base}/members/residents`, { personId: person.id, email: ANA.email });
  await activate(base, access.userId);
  const member = await post(`${base}/members`, { email: GINO.email, fullName: GINO.name, role: 'guard' });
  await activate(base, member.userId);
  const chief = await post(`${base}/members`, { email: JUANA.email, fullName: JUANA.name, role: 'security_chief' });
  await activate(base, chief.userId);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  ana = await phoneSession(browser, ANA.email);
});

test.afterAll(async () => {
  await ana?.context.close();
});

test('la vecina activa los avisos desde la invitación del inicio', async () => {
  const page = ana.page;
  await expect(page.getByRole('heading', { level: 1, name: /^Hola, / })).toBeVisible();
  const nudge = page.getByRole('region', { name: 'Avisos en este teléfono' });
  await expect(nudge).toContainText('Te avisamos cuando la guardia te consulta por una visita');
  await shot(page, 'avisos-01-invitacion');
  await nudge.getByRole('button', { name: 'Activar los avisos' }).click();
  await expect(nudge).toBeHidden();
  await expect.poll(() => subscriptionsOf(ANA.email)).toHaveLength(1);

  await page.getByRole('button', { name: 'Menú', exact: true }).click();
  await page.getByRole('link', { name: 'Mi cuenta' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Mi cuenta' })).toBeVisible();
  const settings = page.getByRole('region', { name: 'Avisos en este teléfono' });
  await expect(settings.getByText('Activados')).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Apagar los avisos en este teléfono' })).toBeVisible();
  await shot(page, 'avisos-02-mi-cuenta');
});

test('la vecina elige qué avisos recibe', async () => {
  const page = ana.page;
  const settings = page.getByRole('region', { name: 'Avisos en este teléfono' });
  const topics = settings.getByRole('group', { name: 'Qué te avisamos' });
  await expect(topics.getByRole('checkbox')).toHaveCount(7);
  const announcements = topics.getByRole('checkbox', { name: 'Comunicados' });
  await expect(announcements).toBeChecked();
  await announcements.uncheck();
  await expect.poll(() => mutedOf(ANA.email)).toEqual(['announcements']);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Avisos en este teléfono' }).getByRole('checkbox', { name: 'Comunicados' })).not.toBeChecked();
  await shot(page, 'avisos-03-que-te-avisamos');
  await page.getByRole('region', { name: 'Avisos en este teléfono' }).getByRole('checkbox', { name: 'Comunicados' }).check();
  await expect.poll(() => mutedOf(ANA.email)).toEqual([]);
});

test('la vecina apaga los avisos desde Mi cuenta', async () => {
  const page = ana.page;
  const settings = page.getByRole('region', { name: 'Avisos en este teléfono' });
  await settings.getByRole('button', { name: 'Apagar los avisos en este teléfono' }).click();
  await expect(settings.getByRole('button', { name: 'Activar los avisos en este teléfono' })).toBeVisible();
  await expect.poll(() => subscriptionsOf(ANA.email)).toEqual([]);
});

test('«Más tarde» esconde la invitación en ese teléfono; el guardia la ve para las emergencias', async ({ browser }) => {
  const gino = await phoneSession(browser, GINO.email);
  try {
    const page = gino.page;
    const nudge = page.getByRole('region', { name: 'Avisos en este teléfono' });
    await expect(nudge).toContainText('te avisamos las emergencias de los vecinos');
    await nudge.getByRole('button', { name: 'Más tarde' }).click();
    await expect(nudge).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(nudge).toBeHidden();
  } finally {
    await gino.context.close();
  }
});

test('la jefa de seguridad recibe los avisos de faltas y rondas, y los puede apagar', async ({ browser }) => {
  const juana = await phoneSession(browser, JUANA.email);
  try {
    const page = juana.page;
    await page.goto('/mi-cuenta');
    // Arriba puede estar también la invitación: el de Mi cuenta es el que explica qué avisa.
    const settings = page
      .getByRole('region', { name: 'Avisos en este teléfono' })
      .filter({ hasText: 'si alguien de la guardia no toma su turno o una ronda programada no se hace' });
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: 'Activar los avisos en este teléfono' }).click();
    const topics = settings.getByRole('group', { name: 'Qué te avisamos' });
    await expect(topics.getByRole('checkbox')).toHaveCount(1);
    const guard = topics.getByRole('checkbox', { name: 'Faltas al turno y rondas sin hacer' });
    await expect(guard).toBeChecked();
    await shot(page, 'avisos-04-jefa');
    await guard.uncheck();
    await expect.poll(() => mutedOf(JUANA.email)).toEqual(['guard']);
  } finally {
    await juana.context.close();
  }
});
