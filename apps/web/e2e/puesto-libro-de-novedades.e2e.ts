import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { barrier } from './pictures';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la entrega 6, libro de novedades: una guardia escribe un incidente con foto, el
 * otro puesto lo ve sin recargar, la guardia cierra el turno con una nota para quien sigue, el
 * guardia siguiente la lee antes de empezar y deja constancia, y la administración lee el libro
 * de todos los puestos y ve quién recibió cada nota.
 *
 * El barrio y las cuentas se preparan por la API. Todo lo del libro se hace en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const NORA = { name: 'Nora Guardia', email: 'nora.libro@example.com' };
const OMAR = { name: 'Omar Guardia', email: 'omar.libro@example.com' };
const PABLO = { name: 'Pablo Guardia', email: 'pablo.libro@example.com' };
const ADMIN = { name: 'Alma Administradora', email: 'alma.libro@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

const INCIDENT = 'Se cortó la luz en el acceso de 03:10 a 03:25. La barrera de entrada quedó caída y la levanté a mano.';
const MAINTENANCE = 'El lector de DNI del puesto 2 tarda en leer. Avisé a mantenimiento.';
const NOTE = 'Queda adentro el camión de la mudanza de la UF 12, sale antes de las 18. El grupo electrógeno quedó sin nafta.';

let communityId = '';
let nora: { context: BrowserContext; page: Page };
let omar: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
}

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  const page = await context.newPage();
  await login(page, email);
  return { context, page };
}

const entries = (page: Page) => page.getByRole('list', { name: 'Novedades', exact: true }).getByRole('listitem');
const handover = (page: Page) => page.getByRole('region', { name: 'Traspaso de turno' });

async function seed(api: APIRequestContext) {
  const auth = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };

  communityId = (await post('/communities', { name: 'Lomas del Libro' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 2' });
  for (const [who, role] of [
    [NORA, 'guard'],
    [OMAR, 'guard'],
    [PABLO, 'guard'],
    [ADMIN, 'community_admin'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  nora = await session(browser, NORA.email);
  omar = await session(browser, OMAR.email);
});

test.afterAll(async () => {
  for (const who of [nora, omar]) await who.context.close();
});

test('sin turno abierto el libro pide tomar un puesto', async () => {
  const { page } = nora;
  await expect(page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await page.goto(`/b/${communityId}/novedades`);
  await expect(page.getByRole('heading', { name: 'Libro de novedades', level: 1 })).toBeVisible();
  await expect(page.getByText('No tenés un turno abierto')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nueva novedad' })).toHaveCount(0);
});

test('la primera guardia del puesto no tiene traspaso que recibir y abre el libro vacío', async () => {
  const { page } = nora;
  await page.goto(`/b/${communityId}/guardia`);
  await page.getByRole('button', { name: 'Tomar Puesto 1' }).click();
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();
  await expect(handover(page)).toHaveCount(0);

  await page.getByRole('link', { name: 'Libro de novedades' }).first().click();
  await expect(page.getByRole('heading', { name: 'Libro de novedades', level: 1 })).toBeVisible();
  await expect(page.getByText('El libro no tiene novedades en este período')).toBeVisible();
  // Desde el puesto se lee lo de las últimas 48 horas: no hay filtros.
  await expect(page.getByRole('form', { name: 'Filtrar el libro' })).toHaveCount(0);

  await omar.page.getByRole('button', { name: 'Tomar Puesto 2' }).click();
  await omar.page.getByRole('link', { name: 'Libro de novedades' }).first().click();
  await expect(omar.page.getByText('El libro no tiene novedades en este período')).toBeVisible();
});

test('escribe un incidente con foto y queda en el libro a su nombre', async () => {
  const { page } = nora;
  const form = page.getByRole('form', { name: 'Nueva novedad' });
  await form.getByRole('radio', { name: 'Incidente' }).check();
  await form.getByLabel('Qué pasó').fill(INCIDENT);
  await form.getByLabel('Archivo de la foto').setInputFiles({ name: 'barrera.png', mimeType: 'image/png', buffer: barrier() });
  await expect(form.getByAltText('Foto 1 de la novedad')).toBeVisible();
  await shot(page, '01-nueva-novedad');
  await form.getByRole('button', { name: 'Guardar en el libro' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Novedad guardada en el libro.' })).toBeVisible();
  await expect(form.getByLabel('Qué pasó')).toHaveValue('');
  await expect(entries(page)).toHaveCount(1);
  const entry = entries(page).first();
  await expect(entry).toContainText('Incidente');
  await expect(entry).toContainText(INCIDENT);
  await expect(entry).toContainText('Nora Guardia · Puesto 1, Acceso principal');
  // La foto se sirve por la API con la sesión del panel.
  const photo = entry.getByAltText('Foto 1 de la novedad de Nora Guardia');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test('el otro puesto la ve sola, sin recargar, y suma la suya', async () => {
  const { page } = omar;
  await expect(entries(page)).toHaveCount(1, { timeout: 15_000 });
  await expect(entries(page).first()).toContainText(INCIDENT);

  const form = page.getByRole('form', { name: 'Nueva novedad' });
  await form.getByRole('radio', { name: 'Mantenimiento' }).check();
  await form.getByLabel('Qué pasó').fill(MAINTENANCE);
  await form.getByRole('button', { name: 'Guardar en el libro' }).click();
  await expect(entries(page)).toHaveCount(2);
  // Lo más nuevo va primero.
  await expect(entries(page).first()).toContainText('Mantenimiento');
  await expect(entries(page).first()).toContainText('Omar Guardia · Puesto 2, Acceso principal');
  await shot(page, '02-libro-desde-el-puesto');
});

test('al cerrar el turno deja una nota para quien sigue', async () => {
  const { page } = nora;
  await page.goto(`/b/${communityId}/guardia`);
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const closing = page.getByRole('region', { name: 'Cerrar el turno' });
  await closing.getByRole('button', { name: 'Cancelar' }).click();
  await expect(closing).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  await closing.getByLabel('Nota para el turno que sigue (opcional)').fill(NOTE);
  await shot(page, '03-cerrar-turno-con-nota');
  await closing.getByRole('button', { name: 'Sí, cerrar el turno' }).click();

  await expect(page.getByRole('heading', { name: 'Turno cerrado', level: 1 })).toBeVisible();
  // Sin movimientos; en el libro, el incidente y la nota de traspaso.
  await expect(page.locator('.resumen dd')).toHaveText(['0', '0', '0', '0', '2']);
});

test('quien toma el puesto lee el traspaso antes de empezar y deja constancia', async ({ browser }) => {
  const pablo = await session(browser, PABLO.email);
  const { page } = pablo;
  await page.getByRole('button', { name: 'Tomar Puesto 1' }).click();
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();

  await expect(handover(page)).toContainText('Nora Guardia tuvo este puesto desde las');
  const left = handover(page).getByRole('list', { name: 'Novedades del turno anterior' }).getByRole('listitem');
  // En el orden en que pasaron: primero el incidente, al final la nota.
  await expect(left).toHaveCount(2);
  await expect(left.nth(0)).toContainText(INCIDENT);
  await expect(left.nth(0).getByRole('img')).toBeVisible();
  await expect(left.nth(1)).toContainText('Nota de traspaso');
  await expect(left.nth(1)).toContainText(NOTE);
  // Lo que escribió el otro puesto no es parte de este traspaso.
  await expect(handover(page)).not.toContainText(MAINTENANCE);
  await shot(page, '04-traspaso-de-turno');

  await handover(page).getByRole('button', { name: 'Recibí el turno y leí las novedades' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Quedó constancia de que recibiste el turno' })).toBeVisible();
  await expect(handover(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();
  await expect(handover(page)).toHaveCount(0);
  await pablo.context.close();
});

test('la administración lee el libro de todos los puestos y ve quién recibió cada nota', async ({ browser }) => {
  const admin = await session(browser, ADMIN.email);
  const { page } = admin;
  await expect(page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Libro de novedades' }).click();
  await expect(page.getByRole('heading', { name: 'Libro de novedades', level: 1 })).toBeVisible();
  // La administración lee el libro: escribir es de la guardia.
  await expect(page.getByRole('heading', { name: 'Nueva novedad' })).toHaveCount(0);

  await expect(entries(page)).toHaveCount(3);
  const note = entries(page).filter({ hasText: 'Nota de traspaso' });
  await expect(note).toContainText(NOTE);
  await expect(note).toContainText('Recibió el puesto Pablo Guardia y dejó constancia de haberla leído el');
  await shot(page, '05-libro-de-la-administracion');

  const filters = page.getByRole('form', { name: 'Filtrar el libro' });
  await filters.getByLabel('Tipo').selectOption({ label: 'Incidente' });
  await filters.getByRole('button', { name: 'Ver' }).click();
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText(INCIDENT);

  await filters.getByLabel('Tipo').selectOption({ label: 'Todos' });
  await filters.getByLabel('Puesto').selectOption({ label: 'Puesto 2 (Acceso principal)' });
  await filters.getByRole('button', { name: 'Ver' }).click();
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText(MAINTENANCE);

  await filters.getByLabel('Desde').fill('2020-01-01');
  await filters.getByLabel('Hasta').fill('2020-01-31');
  await filters.getByRole('button', { name: 'Ver' }).click();
  await expect(page.getByText('No hay novedades con esos filtros')).toBeVisible();
  await admin.context.close();
});

test('en un teléfono el libro entra en el ancho sin desplazarse de costado', async () => {
  const { page } = omar;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/b/${communityId}/novedades`);
  await expect(entries(page)).toHaveCount(3);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'desborde horizontal en novedades').toBeLessThanOrEqual(0);
  await shot(page, '06-libro-en-el-telefono');
  await page.setViewportSize({ width: 1280, height: 720 });
});
