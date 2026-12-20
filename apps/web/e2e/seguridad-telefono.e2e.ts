import { APIRequestContext, Browser, BrowserContext, Locator, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * La guardia en el teléfono: el panel se instala en la pantalla de inicio y las pantallas de la
 * guardia se usan con el dedo. Un guardia toma su puesto y carga una visita desde un teléfono; el
 * rondín toma turno y hace una ronda completa desde el suyo.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const SHOTS = process.env.E2E_SCREENSHOTS;
// Del tamaño de la pantalla, como se ve en el teléfono. La captura de página completa además le
// quita a Chromium la pantalla táctil simulada por el resto de la prueba.
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const GABI = { name: 'Gabi Celular', email: 'gabi.telefono@example.com', role: 'guard' };
const RUFO = { name: 'Rufo Celular', email: 'rufo.telefono@example.com', role: 'patrol_guard' };
/** Lo mínimo que pide una pantalla táctil para tocar sin errarle (44 px, como piden iOS y Android). */
const FINGER = 44;

let code = '';
let gabi: { context: BrowserContext; page: Page };
let rufo: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const communityId = (await post('/communities', { name: 'Barrio del Celular' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 1' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;telefono;patente', '12;Ana Gómez;30123456;propietario;11 5555-1212;'].join(
      '\n',
    ),
  });
  const point = await post(`${base}/checkpoints`, { name: 'Plaza central' });
  code = point.code;
  await post(`${base}/patrol-routes`, { name: 'Vuelta corta', maxMinutes: 20, checkpointIds: [point.id] });
  for (const who of [GABI, RUFO]) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role: who.role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

/** Un teléfono de pantalla táctil, del ancho de uno común. */
async function phone(browser: Browser, email: string) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
  });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

/** La pantalla entra en el ancho y cada botón, campo y opción se puede tocar con el dedo. */
async function fitsTheFinger(page: Page, where: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `desborde horizontal en ${where}`).toBeLessThanOrEqual(0);
  const small = await page.evaluate((finger) => {
    const targets = document.querySelectorAll<HTMLElement>(
      'button, select, input:not([type=radio]):not([type=checkbox]):not([type=file]), .opciones label',
    );
    return [...targets]
      .filter((e) => e.offsetParent !== null && !e.closest('[aria-hidden=true]'))
      .map((e) => ({
        text: (e.textContent || e.getAttribute('aria-label') || e.id).trim(),
        h: e.getBoundingClientRect().height,
      }))
      .filter((t) => t.h > 0 && t.h < finger - 0.5)
      .map((t) => `${t.text.slice(0, 30)} (${Math.round(t.h)} px)`);
  }, FINGER);
  expect(small, `lo que no se toca bien en ${where}`).toEqual([]);
}

const height = async (locator: Locator) => (await locator.boundingBox())?.height ?? 0;

test.beforeAll(async () => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
});

test.afterAll(async () => {
  await gabi?.context.close();
  await rufo?.context.close();
});

test('el panel se instala en la pantalla de inicio con su nombre y su ícono', async ({ page, request: http }) => {
  await page.goto('/ingresar');
  const href = await page.locator('link[rel=manifest]').getAttribute('href');
  expect(href).toBeTruthy();
  const manifest = await (await http.get(href as string)).json();
  expect(manifest).toMatchObject({
    name: 'SurPass',
    short_name: 'SurPass',
    lang: 'es-AR',
    start_url: '/',
    display: 'standalone',
    background_color: '#000000',
    theme_color: '#000000',
  });
  const sizes = (manifest.icons as { src: string; sizes: string; type: string }[]).map((icon) => icon.sizes);
  expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  for (const icon of manifest.icons as { src: string; type: string }[]) {
    const res = await http.get(icon.src);
    expect(res.status(), icon.src).toBe(200);
    expect(res.headers()['content-type']).toBe(icon.type);
  }
  const apple = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  expect((await http.get(apple as string)).status()).toBe(200);
  await expect(page.locator('meta[name=apple-mobile-web-app-title]')).toHaveAttribute('content', 'SurPass');
});

test('el guardia toma su puesto y carga una visita desde el teléfono', async ({ browser }) => {
  gabi = await phone(browser, GABI.email);
  const { page } = gabi;
  await expect(page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await fitsTheFinger(page, 'elegir puesto');
  await page.getByRole('button', { name: 'Tomar Garita 1' }).click();
  await expect(page.getByRole('heading', { name: 'Garita 1', level: 1 })).toBeVisible();

  // El teclado del teléfono muestra «Buscar» en la tecla de Enter.
  const search = page.getByLabel('Quién entra o sale');
  await expect(search).toHaveAttribute('enterkeyhint', 'search');
  await fitsTheFinger(page, 'el puesto');
  await shot(page, '01-puesto-en-el-telefono');

  await search.fill('Pedro Visita');
  await search.press('Enter');
  await page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();
  await expect(page.getByRole('heading', { name: 'Visita sin aviso' })).toBeVisible();
  // Un campo suelto ocupa su alto, sin dejar un hueco debajo.
  const lot = page.locator('.campo').filter({ has: page.getByLabel('UF a la que va') });
  expect(await height(lot)).toBeLessThan(100);
  await fitsTheFinger(page, 'la visita sin aviso');
  await shot(page, '02-visita-en-el-telefono');
});

test('en el teléfono la búsqueda va primero y el menú se abre con un botón', async () => {
  const { page } = gabi;
  await page.reload();
  // Lo que más usa la guardia arriba: la búsqueda antes que los tipos de ingreso.
  const search = page.getByLabel('Quién entra o sale');
  const tiles = page.getByRole('region', { name: '¿Qué entra?' });
  await expect(tiles).toBeVisible();
  expect((await search.boundingBox())!.y).toBeLessThan((await tiles.boundingBox())!.y);

  // Las secciones no ocupan la pantalla: aparecen al tocar «Menú» y se cierran al elegir una.
  const nav = page.getByRole('navigation', { name: 'Secciones' });
  await expect(nav).toBeHidden();
  const menu = page.getByRole('button', { name: 'Menú' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await expect(page.getByRole('button', { name: 'Cerrar el menú' })).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'Padrón' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
  await shot(page, '04-menu-en-el-telefono');
  await nav.getByRole('link', { name: 'Padrón' }).click();
  await expect(page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  await expect(nav).toBeHidden();

  // Cada fila de una tabla se lee como una tarjeta, con el nombre de cada dato, sin correrse de costado.
  const row = page.getByRole('row').filter({ hasText: '12' }).last();
  const lot = row.getByRole('cell').first();
  await expect(lot).toHaveAttribute('data-label', 'UF');
  const people = row.getByRole('cell').last();
  await expect(people).toHaveAttribute('data-label', 'Personas');
  expect((await people.boundingBox())!.y).toBeGreaterThan((await lot.boundingBox())!.y);
  await fitsTheFinger(page, 'el padrón');
  await shot(page, '05-tabla-en-el-telefono');

  // Mi cuenta sigue mostrando las secciones del barrio, para volver.
  await page.getByRole('button', { name: 'Menú' }).click();
  await page.getByRole('link', { name: 'Mi cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Mi cuenta', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Menú' }).click();
  await nav.getByRole('link', { name: 'Puesto de guardia' }).click();
  await expect(page.getByRole('heading', { name: 'Garita 1', level: 1 })).toBeVisible();
});

test('el rondín toma turno y hace la ronda desde el teléfono', async ({ browser }) => {
  rufo = await phone(browser, RUFO.email);
  const { page } = rufo;
  await expect(page.getByRole('heading', { name: 'Mi ronda', level: 1 })).toBeVisible();
  await fitsTheFinger(page, 'Mi ronda');

  const card = page.getByRole('region', { name: 'Mi turno' });
  await card.getByRole('button', { name: 'Tomar turno' }).click();
  await expect(card).toContainText('Estás de turno en Garita 1');

  await page
    .getByRole('article', { name: 'Recorrido Vuelta corta' })
    .getByRole('button', { name: 'Empezar la ronda' })
    .click();
  const codeInput = page.getByLabel('Código del punto');
  await expect(codeInput).toHaveAttribute('enterkeyhint', 'done');
  await fitsTheFinger(page, 'la ronda en curso');
  await shot(page, '03-ronda-en-el-telefono');
  await codeInput.fill(code);
  await codeInput.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Ronda completa' })).toBeVisible();

  await card.getByRole('button', { name: 'Cerrar mi turno' }).click();
  await fitsTheFinger(page, 'cerrar el turno');
  await card.getByRole('button', { name: 'Sí, cerrar mi turno y salir' }).click();
  await expect(page).toHaveURL(/\/ingresar\?cerrado=turno$/);
  await expect(page.getByRole('status')).toContainText('Cerraste tu turno y tu sesión');
});
