import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { barrier } from './pictures';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Marca del barrio: la administración carga el logo, elige los colores y la dirección de la
 * pantalla de ingreso del barrio. El menú se pinta con esos colores y el ingreso propio muestra el
 * nombre y el logo; desde ahí se entra al panel como siempre.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const CARLA = { name: 'Carla Administradora', email: 'carla.marca@example.com' };
const GUS = { name: 'Gus Guardia', email: 'gus.marca@example.com' };
const BARRIO = 'Los Robles con Marca';
const SLUG = 'los-robles-e2e';
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

let carla: { context: BrowserContext; page: Page };
let communityId: string;

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const call = async (method: 'get' | 'post', path: string, data?: unknown) => {
    const res = await api[method](path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await call('post', '/communities', { name: BARRIO })).id;
  const base = `/communities/${communityId}`;
  for (const [who, role] of [
    [CARLA, 'community_admin'],
    [GUS, 'guard'],
  ] as const) {
    const member = await call('post', `${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await call('post', `${base}/members/${member.userId}/activation-link`, {});
    await call('post', '/auth/activate', { token: link.token, password: PASSWORD });
  }
}

async function session(browser: Browser, email: string, from = '/ingresar') {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  await page.goto(from);
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const sidebar = (page: Page) => page.locator('aside.lateral');
const logoOf = (page: Page) => sidebar(page).getByRole('img', { name: `Logo de ${BARRIO}` });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  carla = await session(browser, CARLA.email);
  await expect(carla.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await carla?.context.close();
});

test('la administración carga el logo y el menú lo muestra', async () => {
  const { page } = carla;
  await nav(page).getByRole('link', { name: 'Ajustes del barrio' }).click();
  await page.getByRole('region', { name: 'Más ajustes' }).getByRole('link', { name: 'Marca del barrio' }).click();
  await expect(page.getByRole('heading', { name: 'Marca del barrio', level: 1 })).toBeVisible();
  await expect(page.getByText('Sin logo: el menú y el ingreso muestran solo el nombre del barrio.')).toBeVisible();
  await expect(sidebar(page)).toHaveCSS('background-color', 'rgb(0, 0, 0)');

  await page.getByLabel('Archivo del logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: barrier(320, 120) });
  await expect(page.getByRole('status')).toContainText('Logo guardado');
  await expect(page.getByRole('main').getByRole('img', { name: `Logo de ${BARRIO}` })).toBeVisible();
  await expect(page.getByText(`Lo cargó ${CARLA.name}`)).toBeVisible();
  await expect(logoOf(page)).toBeVisible();
  expect(await logoOf(page).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);
});

test('un color claro no se guarda: el texto del menú no se leería', async () => {
  const { page } = carla;
  const form = page.getByRole('form', { name: 'Colores e ingreso' });
  await form.getByLabel('Color principal').fill('#f5e6c8');
  await form.getByRole('button', { name: 'Guardar la marca' }).click();
  await expect(form.getByRole('alert')).toContainText('Elegí un color principal más oscuro');
});

test('elige los colores y la dirección de ingreso; el menú cambia de color', async () => {
  const { page } = carla;
  const form = page.getByRole('form', { name: 'Colores e ingreso' });
  await form.getByLabel('Color principal').fill('#123a5c');
  await form.getByLabel('Color de acento').fill('#f2c14e');
  await form.getByLabel('Dirección de la pantalla de ingreso (opcional)').fill(SLUG);
  await form.getByRole('button', { name: 'Guardar la marca' }).click();
  await expect(page.getByRole('status')).toContainText(`/ingresar/${SLUG}`);
  await expect(sidebar(page)).toHaveCSS('background-color', 'rgb(18, 58, 92)');
  await expect(form.getByRole('link', { name: new RegExp(`/ingresar/${SLUG}$`) })).toBeVisible();
  await shot(page, '01-marca-del-barrio');
});

test('el ingreso propio del barrio muestra su nombre y su logo, y deja entrar', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  await page.goto(`/ingresar/${SLUG}`);
  await expect(page).toHaveTitle(new RegExp(`Ingresar a ${BARRIO}`));
  await expect(page.getByText(BARRIO, { exact: true })).toBeVisible();
  const logo = page.getByRole('img', { name: `Logo de ${BARRIO}` });
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);
  await expect(page.locator('.portada')).toHaveCSS('background-color', 'rgb(18, 58, 92)');
  await shot(page, '02-ingreso-del-barrio');

  // Un guardia del barrio entra desde ahí y ve el menú con la marca.
  await page.getByLabel('Correo').fill(GUS.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(logoOf(page)).toBeVisible();
  await expect(sidebar(page)).toHaveCSS('background-color', 'rgb(18, 58, 92)');
  await shot(page, '03-panel-con-la-marca');
  await context.close();
});

test('una dirección que no es de ningún barrio no existe', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  const res = await page.goto('/ingresar/no-hay-barrio-asi');
  expect(res?.status()).toBe(404);
  await context.close();
});

test('vuelve a la marca de SurPass y quita el logo', async () => {
  const { page } = carla;
  await page.getByRole('button', { name: 'Quitar el logo' }).click();
  await page.getByRole('button', { name: 'Sí, quitar el logo' }).click();
  await expect(page.getByRole('status')).toContainText('Logo quitado');
  await expect(logoOf(page)).toHaveCount(0);

  const form = page.getByRole('form', { name: 'Colores e ingreso' });
  await form.getByRole('button', { name: 'Volver a los colores de SurPass' }).click();
  await form.getByRole('button', { name: 'Guardar la marca' }).click();
  await expect(page.getByRole('status')).toContainText('Marca guardada');
  await expect(sidebar(page)).toHaveCSS('background-color', 'rgb(0, 0, 0)');
});
