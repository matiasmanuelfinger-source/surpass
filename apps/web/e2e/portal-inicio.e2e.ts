import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { goTo } from './menu';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido del inicio por perfil: la vecina entra y ve lo suyo (expensas, votación pendiente,
 * paquetes) con el botón para invitar; la administración ve lo pendiente del barrio y el menú
 * agrupado con la cuenta arriba; la guardia sigue entrando directo a su puesto.
 *
 * El barrio, el padrón, la liquidación y la votación se preparan por la API.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const ADMIN = { name: 'Inés Administradora', email: 'ines.inicio@example.com' };
const GUARD = { name: 'Gael Guardia', email: 'gael.inicio@example.com' };
const LUZ = { name: 'Luz Herrera', email: 'luz.inicio@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 844 };
const COMMUNITY = 'Barrio del Inicio';

let communityId = '';
let admin: { context: BrowserContext; page: Page };
let luz: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

async function session(browser: Browser, email: string, viewport?: { width: number; height: number }) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
    ...(viewport ? { viewport } : {}),
  });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  await expect(page.getByRole('link', { name: 'SurPass' })).toBeVisible();
  return { context, page };
}

const card = (page: Page, title: string) => page.getByRole('link', { name: new RegExp(`^${title}`) });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });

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

  communityId = (await post('/communities', { name: COMMUNITY })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '7;Luz Herrera;33111222;propietario',
      '8;Tomás Paz;33111333;propietario',
    ].join('\n'),
  });
  for (const [who, role] of [
    [ADMIN, 'community_admin'],
    [GUARD, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const person = (await get(`${base}/persons?search=33111222`))[0];
  const access = await post(`${base}/members/residents`, { personId: person.id, email: LUZ.email });
  await activate(base, access.userId);

  const lots = await get(`${base}/fees/lots`);
  const items = lots.map((l: { lotId: string }) => ({ lotId: l.lotId, amount: 85000 }));
  await post(`${base}/fees/periods`, { period: '2026-11', dueDate: '2026-11-10', items });
  await post(`${base}/polls`, {
    title: '¿Pintamos el club house?',
    kind: 'per_person',
    options: ['Sí', 'No'],
    closesAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
  });
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
});

test.afterAll(async () => {
  for (const who of [admin, luz]) await who?.context.close();
});

test('la vecina entra a su inicio: lo que le toca hoy y el botón para invitar', async ({ browser }) => {
  luz = await session(browser, LUZ.email, PHONE);
  const { page } = luz;
  await expect(page.getByRole('heading', { name: 'Hola, Luz', level: 1 })).toBeVisible();
  await expect(page.getByText(/· UF 7$/)).toBeVisible();

  // Lo que pide atención va primero: la votación en la que le falta votar.
  const cards = page.getByRole('region', { name: 'Lo tuyo' }).getByRole('link');
  await expect(cards.first()).toContainText('Votaciones abiertas');
  await expect(card(page, 'Votaciones abiertas')).toContainText('Te falta votar en 1.');
  await expect(card(page, 'Expensas')).toContainText('$ 85.000,00');
  await expect(card(page, 'Expensas')).toContainText('Saldo de tu cuenta.');
  await expect(card(page, 'Paquetes en la guardia')).toContainText('No tenés paquetes esperando.');
  await expect(card(page, 'Pedidos abiertos')).toContainText('0');
  // Los avisos viven en el inicio: ya no hay carteles arriba de las demás pantallas.
  await expect(page.locator('main p.aviso')).toHaveCount(0);
  await shot(page, '01-inicio-vecina');

  await card(page, 'Votaciones abiertas').click();
  await expect(page.getByRole('heading', { name: 'Votaciones', level: 1 })).toBeVisible();
  await goTo(page, 'Inicio');
  await page.getByRole('link', { name: 'Invitar a alguien' }).click();
  await expect(page.getByRole('heading', { name: 'Invitaciones', level: 1 })).toBeVisible();
});

test('en el teléfono, el menú de la vecina trae la cuenta arriba y las secciones agrupadas', async () => {
  const { page } = luz;
  await page.getByRole('button', { name: 'Menú', exact: true }).click();
  const menu = nav(page);
  await expect(menu.getByRole('link').first()).toHaveText('Inicio');
  for (const group of ['Visitas', 'Mi UF', 'Barrio'])
    await expect(menu.getByRole('group', { name: group })).toBeVisible();
  await expect(
    menu.getByRole('group', { name: 'Mi UF' }).getByRole('link', { name: 'Expensas', exact: true }),
  ).toBeVisible();
  const account = await page.getByRole('link', { name: 'Mi cuenta' }).boundingBox();
  const first = await menu.getByRole('link').first().boundingBox();
  expect(account!.y).toBeLessThan(first!.y);
  await shot(page, '02-menu-vecina');
  await page.getByRole('button', { name: 'Cerrar el menú' }).click();
});

test('la administración entra a lo pendiente del barrio', async ({ browser }) => {
  admin = await session(browser, ADMIN.email);
  const { page } = admin;
  await expect(page.getByRole('heading', { name: `Hoy en ${COMMUNITY}`, level: 1 })).toBeVisible();
  await expect(card(page, 'Expensas por cobrar')).toContainText('$ 170.000,00');
  await expect(card(page, 'Expensas por cobrar')).toContainText('2 UF con saldo.');
  await expect(card(page, 'Votaciones abiertas')).toContainText('1');
  await expect(card(page, 'Pedidos sin resolver')).toContainText('La bandeja está al día.');
  await expect(card(page, 'Adentro ahora')).toContainText('Nadie excedido.');
  await expect(page.getByRole('region', { name: 'Adentro ahora (0)' })).toContainText('No hay visitas adentro');
  await expect(page.getByRole('link', { name: 'Invitar a alguien' })).toHaveCount(0);

  const menu = nav(page);
  await expect(menu.getByRole('link').first()).toHaveText('Inicio');
  for (const group of ['Seguridad', 'Vecinos', 'Configuración']) {
    await expect(menu.getByRole('group', { name: group })).toBeVisible();
  }
  await expect(menu.getByRole('group', { name: 'Vecinos' }).getByRole('link', { name: 'Padrón' })).toBeVisible();
  const account = await page.getByRole('link', { name: 'Mi cuenta' }).boundingBox();
  const first = await menu.getByRole('link').first().boundingBox();
  expect(account!.y).toBeLessThan(first!.y);
  await shot(page, '03-inicio-administracion');

  await card(page, 'Expensas por cobrar').click();
  await expect(page.getByRole('heading', { name: 'Expensas', level: 1 })).toBeVisible();
});

test('la guardia sigue entrando directo a su puesto, sin inicio', async ({ browser }) => {
  const guard = await session(browser, GUARD.email);
  await expect(guard.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await expect(nav(guard.page).getByRole('link', { name: 'Inicio' })).toHaveCount(0);
  await guard.context.close();
});
