import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Permisos del barrio: la administración le da a la guardia la lista de bloqueo y le saca la
 * paquetería. El guardia lo ve en su menú la próxima vez que abre una pantalla, y la
 * administración vuelve a los permisos de fábrica.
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
const DORA = { name: 'Dora Administradora', email: 'dora.permisos@example.com' };
const OMAR = { name: 'Omar Guardia', email: 'omar.permisos@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

let dora: { context: BrowserContext; page: Page };
let omar: { context: BrowserContext; page: Page };
let communityId: string;

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Barrio de los Permisos' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Sur' });
  for (const [who, role] of [
    [DORA, 'community_admin'],
    [OMAR, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const guardRole = (page: Page) => page.getByRole('group', { name: 'Permisos de Guardia' });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  dora = await session(browser, DORA.email);
  omar = await session(browser, OMAR.email);
  await expect(omar.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await expect(nav(omar.page).getByRole('link', { name: 'Paquetes' })).toBeVisible();
  await expect(nav(omar.page).getByRole('link', { name: 'Bloqueos' })).toHaveCount(0);
});

test.afterAll(async () => {
  await dora?.context.close();
  await omar?.context.close();
});

test('la administración le da a la guardia los bloqueos y le saca la paquetería', async () => {
  const page = dora.page;
  await page.goto(`/b/${communityId}/ajustes`);
  await page.getByRole('link', { name: 'Permisos del personal y la guardia' }).click();
  await expect(page.getByRole('heading', { name: 'Permisos del personal y la guardia', level: 1 })).toBeVisible();

  const guard = guardRole(page);
  await expect(guard.getByRole('checkbox', { name: /Recibir y entregar paquetes/ })).toBeChecked();
  await expect(guard.getByRole('checkbox', { name: /Cargar y levantar bloqueos/ })).not.toBeChecked();
  // Lo que administra el barrio no se ofrece.
  await expect(page.getByRole('checkbox', { name: /Configurar|Auditoría del barrio/ })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Permisos de Administrador del barrio' })).toHaveCount(0);

  await guard.getByRole('checkbox', { name: /Cargar y levantar bloqueos/ }).check();
  await guard.getByRole('checkbox', { name: /Recibir y entregar paquetes/ }).uncheck();
  await expect(guard.getByText('Agregado')).toBeVisible();
  await expect(guard.getByText('Quitado')).toBeVisible();
  await shot(page, 'permisos-cambiados');
  await page.getByRole('button', { name: 'Guardar permisos' }).click();
  await expect(page.getByRole('status')).toContainText('Permisos guardados');
  await expect(page.getByRole('button', { name: 'Guardar permisos' })).toBeDisabled();

  // Quedan guardados al volver a abrir la pantalla.
  await page.reload();
  await expect(guardRole(page).getByRole('checkbox', { name: /Cargar y levantar bloqueos/ })).toBeChecked();
  await expect(guardRole(page).getByRole('checkbox', { name: /Recibir y entregar paquetes/ })).not.toBeChecked();
});

test('el guardia ve el cambio en su menú', async () => {
  const page = omar.page;
  await page.reload();
  await expect(nav(page).getByRole('link', { name: 'Bloqueos' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Paquetes' })).toHaveCount(0);
  await nav(page).getByRole('link', { name: 'Bloqueos' }).click();
  await expect(page.getByRole('heading', { name: 'Bloqueos', level: 1 })).toBeVisible();
  await shot(page, 'guardia-con-bloqueos');
});

test('la administración vuelve a los permisos de fábrica y queda en la auditoría', async () => {
  const page = dora.page;
  await page.getByRole('button', { name: 'Volver a los de fábrica' }).click();
  await expect(guardRole(page).getByRole('checkbox', { name: /Cargar y levantar bloqueos/ })).not.toBeChecked();
  await page.getByRole('button', { name: 'Guardar permisos' }).click();
  await expect(page.getByRole('status')).toContainText('Permisos guardados');

  // Sin el permiso, la pantalla de bloqueos ya no se abre; vuelve a su puesto.
  await omar.page.reload();
  await expect(omar.page.getByRole('heading', { name: 'Bloqueos', level: 1 })).toHaveCount(0);
  await omar.page.goto(`/b/${communityId}/guardia`);
  await expect(nav(omar.page).getByRole('link', { name: 'Paquetes' })).toBeVisible();
  await expect(nav(omar.page).getByRole('link', { name: 'Bloqueos' })).toHaveCount(0);

  await page.goto(`/b/${communityId}/auditoria`);
  await expect(page.getByText('Ajustó los permisos de un rol').first()).toBeVisible();
  await expect(page.getByText('Cargar y levantar bloqueos').first()).toBeVisible();
});
