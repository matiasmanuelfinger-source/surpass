import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { dark, face } from './pictures';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Fotos del padrón para los faciales: la administración carga la foto de una vecina desde su UF;
 * soporte ve en Equipos que el facial la tiene por cargar y simula la carga del agente; la
 * administración ve que ya está en el facial y, al quitarla, el facial la tiene por quitar. Un
 * vecino carga la suya desde el portal la primera vez, y una foto oscura no pasa la revisión.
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
const ADA = { name: 'Ada Administradora', email: 'ada.faciales@example.com' };
const TEO = { email: 'teo.faciales@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const FACIAL = 'Facial de la entrada';

let sop: { context: BrowserContext; page: Page };
let ada: { context: BrowserContext; page: Page };
let teo: { context: BrowserContext; page: Page };
let communityId: string;
let lotId: string;

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const call = async (method: 'get' | 'post', path: string, data?: unknown) => {
    const res = await api[method](path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await call('post', '/communities', { name: 'Los Ceibos con Faciales' })).id;
  const base = `/communities/${communityId}`;
  const gate = await call('post', `${base}/gates`, { name: 'Acceso principal' });
  const post = await call('post', `${base}/gates/${gate.id}/posts`, { name: 'Garita principal' });
  await call('post', `${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '71;Rosa Facial;24888111;propietario',
      '72;Teo Portal;24888222;propietario',
    ].join('\n'),
  });
  const [teoPerson] = await call('get', `${base}/persons?search=24888222`);
  const teoAccess = await call('post', `${base}/members/residents`, { personId: teoPerson.id, email: TEO.email });
  const teoLink = await call('post', `${base}/members/${teoAccess.userId}/activation-link`, {});
  await call('post', '/auth/activate', { token: teoLink.token, password: PASSWORD });
  const lots: { id: string; code: string }[] = await call('get', `${base}/lots`);
  lotId = lots.find((l) => l.code === '71')!.id;
  await call('post', `${base}/devices`, {
    guardPostId: post.id,
    name: FACIAL,
    brand: 'hikvision',
    kind: 'face_terminal',
    direction: 'entry',
  });
  const member = await call('post', `${base}/members`, { email: ADA.email, fullName: ADA.name, role: 'community_admin' });
  const link = await call('post', `${base}/members/${member.userId}/activation-link`, {});
  await call('post', '/auth/activate', { token: link.token, password: PASSWORD });
}

async function session(browser: Browser, email: string, password = PASSWORD) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const card = (page: Page) => page.getByRole('article', { name: `Equipo ${FACIAL}` });
const photoPanel = (page: Page) => page.getByRole('region', { name: 'Foto para los faciales de Rosa Facial' });

async function openRosa(page: Page) {
  await page.goto(`/b/${communityId}/padron/lotes/${lotId}`);
  await page.getByRole('row', { name: /Rosa Facial/ }).getByRole('button', { name: 'Corregir datos' }).click();
  await expect(photoPanel(page)).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  sop = await session(browser, SUPER_ADMIN.email, SUPER_ADMIN.password);
  ada = await session(browser, ADA.email);
  await fromHome(ada.page, 'Padrón');
  teo = await session(browser, TEO.email);
});

test.afterAll(async () => {
  await sop?.context.close();
  await ada?.context.close();
  await teo?.context.close();
});

test('la administración carga la foto de una vecina desde su UF', async () => {
  const { page } = ada;
  await openRosa(page);
  const panel = photoPanel(page);
  await expect(panel).toContainText('Sin foto: los faciales no la reconocen.');
  // Es un dato biométrico: sin el consentimiento no se elige la foto.
  await expect(panel.getByRole('button', { name: 'Cargar la foto' })).toBeDisabled();
  await panel.getByLabel('Rosa Facial firmó su consentimiento para que el barrio use su foto en los faciales.').check();
  await panel.getByLabel('Archivo de la foto de Rosa Facial').setInputFiles({
    name: 'rosa.png',
    mimeType: 'image/png',
    buffer: face(),
  });
  await expect(panel.getByRole('status')).toContainText('Foto guardada');
  await expect(panel.getByRole('img', { name: 'Foto de Rosa Facial' })).toBeVisible();
  await expect(panel).toContainText('Cargada en 0 de 1 facial.');
  await expect(panel).toContainText(`La cargó ${ADA.name}`);
  await shot(page, '01-foto-en-el-padron');
});

test('soporte ve el facial con la foto por cargar y simula la carga del agente', async () => {
  const { page } = sop;
  await page.goto(`/b/${communityId}/equipos`);
  const facial = card(page);
  await expect(facial).toContainText('Fotos del padrón: 0 de 1 cargadas · 1 por cargar');
  await facial.getByRole('button', { name: 'Ver quiénes están' }).click();
  const table = facial.getByRole('table', { name: `Fotos en ${FACIAL}` });
  await expect(table.getByRole('row', { name: /Rosa Facial/ })).toContainText('Por cargar');
  await facial.getByRole('button', { name: 'Simular la carga de fotos' }).click();
  await expect(table.getByRole('row', { name: /Rosa Facial/ })).toContainText('Cargada (simulado)');
  await expect(facial).toContainText('Fotos del padrón: 1 de 1 cargadas');
  await shot(page, '02-facial-con-fotos');
});

test('la administración ve el estado del facial pero no lo simula', async () => {
  const { page } = ada;
  await page.goto(`/b/${communityId}/equipos`);
  const facial = card(page);
  await expect(facial).toContainText('Fotos del padrón: 1 de 1 cargadas');
  await expect(facial.getByRole('button', { name: 'Simular la carga de fotos' })).toHaveCount(0);
  await openRosa(page);
  await expect(photoPanel(page)).toContainText('Cargada en 1 de 1 facial.');
});

test('al quitar la foto se borra y el facial la tiene por quitar', async () => {
  const { page } = ada;
  const panel = photoPanel(page);
  await panel.getByRole('button', { name: 'Quitar la foto' }).click();
  await panel.getByRole('button', { name: 'Sí, borrar la foto' }).click();
  await expect(panel.getByRole('status')).toContainText('Foto quitada');
  await expect(panel).toContainText('Sin foto');
  await expect(panel.getByRole('img')).toHaveCount(0);

  await sop.page.reload();
  const facial = card(sop.page);
  await expect(facial).toContainText('1 por quitar');
  await facial.getByRole('button', { name: 'Ver quiénes están' }).click();
  await expect(facial.getByRole('row', { name: /Rosa Facial/ })).toContainText('Por quitar');
  await facial.getByRole('button', { name: 'Simular la carga de fotos' }).click();
  await expect(facial).toContainText('Nadie del padrón tiene foto cargada para este facial.');
});

test('el vecino ve en su inicio que le falta la foto, la carga desde el portal y una oscura no pasa', async () => {
  const { page } = teo;
  await page.goto(`/b/${communityId}`);
  const reminder = page.getByRole('link', { name: /Tu foto para el facial/ });
  await expect(reminder).toContainText('Cargala para entrar sin esperar en la guardia.');
  await reminder.click();
  await expect(page.getByRole('heading', { name: 'Mi foto para el facial', level: 1 })).toBeVisible();
  const mine = page.getByRole('region', { name: 'Mi foto para el facial' });
  await expect(mine).toContainText('Sin gorra, capucha ni anteojos de sol.');

  const file = mine.getByLabel('Archivo de la foto de vos');
  // Sin aceptar el consentimiento la foto no se toma.
  await expect(mine.getByRole('button', { name: 'Sacar o elegir mi foto' })).toBeDisabled();
  await file.setInputFiles({ name: 'teo.png', mimeType: 'image/png', buffer: face() });
  await expect(mine.getByRole('alert')).toContainText('Primero marcá la casilla del consentimiento');
  await mine.getByLabel(/Acepto que el barrio use esta foto/).check();
  await file.setInputFiles({ name: 'oscura.png', mimeType: 'image/png', buffer: dark() });
  const problem = mine.getByRole('alert');
  await expect(problem).toContainText('Esta foto no sirve para el facial');
  await expect(problem).toContainText('Está muy oscura');
  await expect(problem.getByRole('button', { name: 'Guardarla igual' })).toHaveCount(0);
  await shot(page, '03-portal-foto-que-no-sirve');

  await file.setInputFiles({ name: 'teo.png', mimeType: 'image/png', buffer: face() });
  await expect(mine.getByRole('status')).toContainText('Tu foto quedó guardada');
  await expect(mine.getByRole('img', { name: 'Mi foto para el facial' })).toBeVisible();
  await expect(mine).toContainText('Cargada en 0 de 1 facial.');
  await expect(mine).toContainText('Para cambiarla, pedíselo a la administración.');
  await expect(mine.getByRole('button', { name: 'Sacar o elegir mi foto' })).toHaveCount(0);
  await shot(page, '04-portal-mi-foto');
  await page.goto(`/b/${communityId}/invitaciones`);
  await expect(page.getByText('Cargá tu foto para entrar con el facial')).toHaveCount(0);
});

test('el vecino borra su foto cuando quiere y puede volver a cargarla', async () => {
  const { page } = teo;
  await page.goto(`/b/${communityId}/mi-foto`);
  const mine = page.getByRole('region', { name: 'Mi foto para el facial' });
  await mine.getByRole('button', { name: 'Borrar mi foto' }).click();
  await mine.getByRole('button', { name: 'Sí, borrar mi foto' }).click();
  await expect(mine.getByRole('status')).toContainText('Tu foto quedó borrada');
  await expect(mine.getByRole('img', { name: 'Mi foto para el facial' })).toHaveCount(0);
  await expect(mine.getByRole('button', { name: 'Sacar o elegir mi foto' })).toBeVisible();
  await mine.getByLabel(/Acepto que el barrio use esta foto/).check();
  await mine.getByLabel('Archivo de la foto de vos').setInputFiles({ name: 'teo.png', mimeType: 'image/png', buffer: face() });
  await expect(mine.getByRole('status')).toContainText('Tu foto quedó guardada');
});

test('la política de privacidad se lee sin sesión, desde el ingreso', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByRole('link', { name: 'Política de privacidad' }).click();
  await expect(page.getByRole('heading', { name: 'Política de privacidad', level: 1 })).toBeVisible();
  await expect(page.getByText('Ley 25.326').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tus derechos' })).toBeVisible();
  await shot(page, '06-politica-de-privacidad');
  await context.close();
});

test('la administración puede guardar igual una foto que no pasa la revisión', async () => {
  const { page } = ada;
  await openRosa(page);
  const panel = photoPanel(page);
  await panel.getByLabel('Rosa Facial firmó su consentimiento para que el barrio use su foto en los faciales.').check();
  await panel.getByLabel('Archivo de la foto de Rosa Facial').setInputFiles({
    name: 'oscura.png',
    mimeType: 'image/png',
    buffer: dark(),
  });
  await expect(panel.getByRole('alert')).toContainText('Está muy oscura');
  await panel.getByRole('button', { name: 'Guardarla igual' }).click();
  await expect(panel.getByRole('status')).toContainText('Foto guardada');
});
