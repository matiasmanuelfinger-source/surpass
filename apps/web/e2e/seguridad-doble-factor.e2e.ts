import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, enrollInPanel, freshCode, rememberSecret } from './second-factor';

/**
 * Recorrido del doble factor obligatorio para administradores: la primera vez que entra, la
 * administradora lo activa con la app del teléfono y guarda sus códigos de recuperación; después
 * entra con contraseña y código, o con un código de recuperación si perdió el teléfono; y otra
 * administradora se lo quita para que lo active de nuevo.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const DORA = { name: 'Dora Administradora', email: 'dora.doblefactor@example.com', password: PASSWORD };
const EMA = { name: 'Ema Administradora', email: 'ema.doblefactor@example.com', password: PASSWORD };
const SHOTS = process.env.E2E_SCREENSHOTS;

let communityId = '';
let recoveryCodes: string[] = [];

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function newPage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  return { context, page: await context.newPage() };
}

/** Solo la contraseña: lo que sigue depende de cada prueba. */
async function password(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
}

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Altos del Código' })).id;
  const base = `/communities/${communityId}`;
  for (const who of [DORA, EMA]) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role: 'community_admin' });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

test.beforeAll(async () => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
});

test('la primera vez que entra, la administradora tiene que activar el doble factor', async ({ browser }) => {
  const { context, page } = await newPage(browser);
  await password(page, DORA.email);
  await expect(page).toHaveURL(/\/doble-factor$/);
  await expect(page.getByRole('heading', { name: 'Activá el doble factor', level: 1 })).toBeVisible();
  await expect(page.getByText('Tu cuenta administra SurPass.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Código QR para la app' })).toBeVisible();
  await expect(page.getByLabel('Clave para la app')).toHaveText(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
  await shot(page, '01-activar-doble-factor');

  // Antes de activarlo no llega a ninguna otra pantalla.
  await page.goto(`/b/${communityId}/padron`);
  await expect(page).toHaveURL(/\/doble-factor$/);

  // Un código equivocado no lo activa.
  await page.getByLabel('Escribí el código que muestra la app').fill('000000');
  await page.getByRole('button', { name: 'Activar el doble factor' }).click();
  await expect(page.locator('p[role=alert]')).toHaveText(
    'El código no es válido. Escribí el que muestra la app ahora.',
  );

  await page.goto('/doble-factor');
  await expect(page.getByLabel('Clave para la app')).toBeVisible();
  recoveryCodes = await enrollAndShoot(page);
  expect(recoveryCodes).toHaveLength(10);
  await expect(page.getByRole('heading', { name: /^Hoy en /, level: 1 })).toBeVisible();
  await context.close();
});

/** Lo mismo que hace enrollInPanel, con la captura de los códigos antes de seguir. */
async function enrollAndShoot(page: Page): Promise<string[]> {
  rememberSecret(DORA.email, (await page.getByLabel('Clave para la app').textContent()) ?? '');
  await page.getByLabel('Escribí el código que muestra la app').fill(await freshCode(DORA.email));
  await page.getByRole('button', { name: 'Activar el doble factor' }).click();
  await expect(page.getByRole('status')).toContainText('Listo. Desde ahora, para entrar te pedimos la contraseña');
  const codes = (
    await page.getByRole('list', { name: 'Códigos de recuperación' }).getByRole('listitem').allTextContents()
  ).map((c) => c.trim());
  await shot(page, '02-codigos-de-recuperacion');
  await page.getByRole('button', { name: 'Ya los guardé, seguir' }).click();
  return codes;
}

test('después entra con la contraseña y el código de la app', async ({ browser }) => {
  const { context, page } = await newPage(browser);
  await password(page, DORA.email);
  const code = page.getByLabel('Código', { exact: true });
  await expect(code).toBeVisible();
  // El campo del código empieza vacío: no arrastra lo escrito en el correo.
  await expect(code).toHaveValue('');
  await expect(page).toHaveURL(/\/ingresar$/);
  await shot(page, '03-ingresar-con-codigo');

  await code.fill('000000');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.locator('p[role=alert]')).toHaveText(
    'El código no es válido. Escribí el que muestra la app ahora.',
  );
  await code.fill(await freshCode(DORA.email));
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: /^Hoy en /, level: 1 })).toBeVisible();
  await context.close();
});

test('si perdió el teléfono entra con un código de recuperación, que sirve una sola vez', async ({ browser }) => {
  const { context, page } = await newPage(browser);
  await password(page, DORA.email);
  await page.getByLabel('Código', { exact: true }).fill(recoveryCodes[0]);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: /^Hoy en /, level: 1 })).toBeVisible();

  await page.getByRole('link', { name: 'Mi cuenta' }).click();
  const section = page.getByRole('region', { name: 'Doble factor' });
  await expect(section).toContainText('Activado el');
  await expect(section).toContainText('Te quedan 9 códigos de recuperación.');
  await shot(page, '04-mi-cuenta-doble-factor');
  await context.close();

  const again = await newPage(browser);
  await password(again.page, DORA.email);
  await again.page.getByLabel('Código', { exact: true }).fill(recoveryCodes[0]);
  await again.page.getByRole('button', { name: 'Entrar' }).click();
  await expect(again.page.locator('p[role=alert]')).toHaveText(
    'El código no es válido. Escribí el que muestra la app ahora.',
  );
  await again.context.close();
});

test('otra administradora le quita el doble factor y al entrar lo activa de nuevo', async ({ browser }) => {
  const ema = await newPage(browser);
  await password(ema.page, EMA.email);
  await expect(ema.page).toHaveURL(/\/doble-factor$/);
  await enrollInPanel(ema.page, EMA.email);
  await ema.page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Usuarios' }).click();
  const row = ema.page.getByRole('row', { name: new RegExp(DORA.name) });
  await expect(row).toContainText('Doble factor');
  // El propio no se quita desde la lista.
  await expect(
    ema.page.getByRole('row', { name: new RegExp(EMA.name) }).getByRole('button', { name: 'Quitar el doble factor' }),
  ).toHaveCount(0);
  await row.getByText('Acciones', { exact: true }).click();
  await row.getByRole('button', { name: 'Quitar el doble factor' }).click();
  await row.getByRole('button', { name: `Sí, quitar el doble factor de ${DORA.name}` }).click();
  await expect(ema.page.getByRole('status')).toContainText(
    `Le quitaste el doble factor a ${DORA.name} y se cerraron sus sesiones.`,
  );
  await expect(row).not.toContainText('Doble factor');
  await shot(ema.page, '05-usuarios-quitar-doble-factor');
  await ema.context.close();

  const dora = await newPage(browser);
  await password(dora.page, DORA.email);
  await expect(dora.page).toHaveURL(/\/doble-factor$/);
  await enrollInPanel(dora.page, DORA.email);
  await expect(dora.page.getByRole('heading', { name: /^Hoy en /, level: 1 })).toBeVisible();
  await dora.context.close();
});

test('en un teléfono la activación entra en el ancho sin desplazarse de costado', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
    locale: 'es-AR',
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  const page = await context.newPage();
  const api = await request.newContext({ baseURL: E2E_API_URL });
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const fede = { email: 'fede.doblefactor@example.com', name: 'Fede Administrador' };
  const member = await (
    await api.post(`/communities/${communityId}/members`, {
      data: { email: fede.email, fullName: fede.name, role: 'community_admin' },
      headers,
    })
  ).json();
  const link = await (
    await api.post(`/communities/${communityId}/members/${member.userId}/activation-link`, { headers })
  ).json();
  await api.post('/auth/activate', { data: { token: link.token, password: PASSWORD } });
  await api.dispose();

  await password(page, fede.email);
  await expect(page).toHaveURL(/\/doble-factor$/);
  await expect(page.getByLabel('Clave para la app')).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(page, '06-activar-en-el-telefono');
  await context.close();
});
