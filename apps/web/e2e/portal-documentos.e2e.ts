import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { goTo } from './menu';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de los documentos del barrio: la administración carga el reglamento para todos y un
 * protocolo solo para el personal; la vecina ve y abre el reglamento, no el protocolo; la guardia
 * ve el protocolo; la administración retira un documento viejo con motivo.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const ADMIN = { name: 'Alba Administradora', email: 'alba.documentos@example.com' };
const GUARD = { name: 'Gael Guardia', email: 'gael.documentos@example.com' };
const ANA = { name: 'Ana Papeles', email: 'ana.documentos@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 844 };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

let communityId = '';
let admin: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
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
  communityId = (await post('/communities', { name: 'Barrio de los Papeles' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;telefono', '3;Ana Papeles;30.333.444;propietario;11 5555-3333'].join('\n'),
  });
  for (const [who, role] of [
    [ADMIN, 'community_admin'],
    [GUARD, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const person = (await get(`${base}/persons?search=${encodeURIComponent(ANA.name)}`))[0];
  const access = await post(`${base}/members/residents`, { personId: person.id, email: ANA.email });
  await activate(base, access.userId);
}

const list = (page: Page) => page.getByRole('list', { name: 'Documentos', exact: true });
const item = (page: Page, title: string) => list(page).getByRole('listitem').filter({ hasText: title });

async function upload(page: Page, title: string, audience: string, fileName: string) {
  const button = page.locator('details.nuevo-item > summary', { hasText: 'Cargar un documento' });
  const open = await button.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!open) await button.click();
  const form = page.getByRole('form', { name: 'Cargar un documento' });
  await form.getByLabel('Título').fill(title);
  await form.getByLabel('Para quién es').selectOption({ label: audience });
  await form.getByLabel('PDF o foto').setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: PDF });
  await expect(form.getByText(`Listo: ${fileName}`)).toBeVisible();
  await form.getByRole('button', { name: 'Cargar el documento' }).click();
  await expect(page.getByRole('status')).toContainText(`Se cargó «${title}»`);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  admin = await session(browser, ADMIN.email);
});

test.afterAll(async () => {
  await admin?.context.close();
});

test('la administración carga el reglamento para todos y un protocolo para el personal', async () => {
  const page = admin.page;
  await goTo(page, 'Documentos');
  await expect(page.getByRole('heading', { level: 1, name: 'Documentos del barrio' })).toBeVisible();
  await upload(page, 'Reglamento de convivencia', 'Para todos', 'reglamento.pdf');
  await upload(page, 'Protocolo de la guardia', 'Para el personal y la guardia', 'protocolo.pdf');
  await upload(page, 'Reglamento 2025', 'Para todos', 'viejo.pdf');
  await expect(item(page, 'Protocolo de la guardia')).toContainText('Para el personal y la guardia');
  await shot(page, 'documentos-01-administracion');
});

test('la vecina ve el reglamento y lo abre, pero no el protocolo del personal', async ({ browser }) => {
  const ana = await session(browser, ANA.email, PHONE);
  try {
    const page = ana.page;
    await goTo(page, 'Documentos');
    await expect(item(page, 'Reglamento de convivencia')).toBeVisible();
    await expect(item(page, 'Protocolo de la guardia')).toHaveCount(0);
    const link = item(page, 'Reglamento de convivencia').getByRole('link', { name: /^Abrir PDF/ });
    const href = await link.getAttribute('href');
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('application/pdf');
    await shot(page, 'documentos-02-vecina');
  } finally {
    await ana.context.close();
  }
});

test('la guardia ve el protocolo', async ({ browser }) => {
  const guard = await session(browser, GUARD.email);
  try {
    await goTo(guard.page, 'Documentos');
    await expect(item(guard.page, 'Protocolo de la guardia')).toBeVisible();
    await expect(item(guard.page, 'Reglamento de convivencia')).toBeVisible();
  } finally {
    await guard.context.close();
  }
});

test('la administración retira el reglamento viejo con motivo', async () => {
  const page = admin.page;
  await item(page, 'Reglamento 2025').getByRole('button', { name: 'Retirar' }).click();
  const form = page.getByRole('form', { name: 'Retirar Reglamento 2025' });
  await form.getByLabel('Por qué se retira').fill('Lo reemplaza el reglamento de convivencia.');
  await form.getByRole('button', { name: 'Retirar el documento' }).click();
  await expect(page.getByRole('status')).toContainText('Se retiró «Reglamento 2025»');
  await expect(item(page, 'Reglamento 2025')).toHaveCount(0);
  await page.getByText('Retirados (1)').click();
  await expect(page.getByText('Lo reemplaza el reglamento de convivencia.')).toBeVisible();
});
