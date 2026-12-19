import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Ajustes del barrio: la administración corrige el nombre y carga la dirección y el teléfono de la
 * guardia, que el invitado ve en su invitación. En Reglas de acceso ajusta lo que antes era fijo:
 * cuánto tiene la UF para responder, cuánto sirve una aprobación y desde cuándo entran los
 * invitados de un evento.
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
const DORA = { name: 'Dora Administradora', email: 'dora.ajustes@example.com' };
const RITA = { email: 'rita.ajustes@example.com', password: PASSWORD };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());

let dora: { context: BrowserContext; page: Page };
let communityId: string;
let invitationToken: string;

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const call = async (method: 'get' | 'post', path: string, data?: unknown, auth = headers) => {
    const res = await api[method](path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await call('post', '/communities', { name: 'Barrio sin Ajustar' })).id;
  const base = `/communities/${communityId}`;
  await call('post', `${base}/registry/import`, { csv: 'lote;nombre;documento;vinculo\n41;Rita Residente;27444111;propietario' });
  const member = await call('post', `${base}/members`, { email: DORA.email, fullName: DORA.name, role: 'community_admin' });
  const link = await call('post', `${base}/members/${member.userId}/activation-link`, {});
  await call('post', '/auth/activate', { token: link.token, password: PASSWORD });

  const [rita] = await call('get', `${base}/persons?search=27444111`);
  const access = await call('post', `${base}/members/residents`, { personId: rita.id, email: RITA.email });
  const ritaLink = await call('post', `${base}/members/${access.userId}/activation-link`, {});
  await call('post', '/auth/activate', { token: ritaLink.token, password: PASSWORD });
  const lot = (await call('get', `${base}/lots`)).find((l: { code: string }) => l.code === '41');
  const ritaAuth = { Authorization: `Bearer ${await apiToken(api, RITA)}` };
  const invitation = await call(
    'post',
    `${base}/lots/${lot.id}/authorizations`,
    { kind: 'single', guestName: 'Iván Invitado', date: today },
    ritaAuth,
  );
  invitationToken = String(invitation.link).split('/').pop()!;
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

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  dora = await session(browser, DORA.email);
  await expect(dora.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await dora?.context.close();
});

test('la administración corrige el nombre y carga la dirección y el teléfono de la guardia', async () => {
  const { page } = dora;
  await nav(page).getByRole('link', { name: 'Ajustes del barrio' }).click();
  await expect(page.getByRole('heading', { name: 'Ajustes del barrio', level: 1 })).toBeVisible();
  const form = page.getByRole('form', { name: 'Datos del barrio' });
  await expect(form.getByLabel('Nombre del barrio')).toHaveValue('Barrio sin Ajustar');
  await form.getByLabel('Nombre del barrio').fill('Los Ceibos');
  await form.getByLabel('Tipo').selectOption({ label: 'Country' });
  await form.getByLabel('Dirección (opcional)').fill('Ruta 8 km 52, Pilar');
  await form.getByLabel('Teléfono de la guardia (opcional)').fill('11 4444-5555');
  await form.getByRole('button', { name: 'Guardar los datos' }).click();
  await expect(form.getByRole('status')).toContainText('Datos guardados');
  await expect(page.locator('.lateral-barrio')).toContainText('Los Ceibos');

  // Un teléfono con letras no se guarda.
  await form.getByLabel('Teléfono de la guardia (opcional)').fill('llamar a Juan');
  await form.getByRole('button', { name: 'Guardar los datos' }).click();
  await expect(form.getByRole('alert')).toHaveText(
    'El teléfono de la guardia va con números, y si querés con +, espacios, guiones o paréntesis.',
  );
  await form.getByLabel('Teléfono de la guardia (opcional)').fill('11 4444-5555');
  await form.getByRole('button', { name: 'Guardar los datos' }).click();
  await expect(form.getByRole('status')).toContainText('Datos guardados');

  const more = page.getByRole('region', { name: 'Más ajustes' });
  for (const name of ['Reglas de acceso', 'Marca del barrio', 'Accesos y puestos', 'Cobro en línea']) {
    await expect(more.getByRole('link', { name })).toBeVisible();
  }
  await shot(page, '01-ajustes-del-barrio');
});

test('el invitado ve la dirección del barrio y el teléfono de la guardia', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  await page.goto(`/i/${invitationToken}`);
  await expect(page.getByText('Los Ceibos', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ruta 8 km 52, Pilar' })).toHaveAttribute('href', /google\.com\/maps/);
  await expect(page.getByRole('link', { name: '11 4444-5555' })).toHaveAttribute('href', 'tel:1144445555');
  await shot(page, '02-invitacion-con-datos-del-barrio');
  await context.close();
});

test('en Reglas de acceso se ajustan los tiempos que antes eran fijos', async () => {
  const { page } = dora;
  await page.goto(`/b/${communityId}/ajustes`);
  await page.getByRole('region', { name: 'Más ajustes' }).getByRole('link', { name: 'Reglas de acceso' }).click();
  const form = page.getByRole('form', { name: 'Reglas de acceso' });
  await expect(form.getByLabel('Tiempo para responder la consulta')).toHaveValue('10');
  await expect(form.getByLabel('Validez de una aprobación')).toHaveValue('30');
  await expect(form.getByLabel('Entrada a un evento antes de que empiece')).toHaveValue('60');
  await form.getByLabel('Validez de una aprobación').fill('45');
  await form.getByLabel('Entrada a un evento antes de que empiece').fill('15');
  await form.getByRole('button', { name: /Guardar/ }).click();
  await expect(page.getByRole('status')).toContainText('Reglas guardadas');
  await page.reload();
  await expect(form.getByLabel('Validez de una aprobación')).toHaveValue('45');
  await expect(form.getByLabel('Entrada a un evento antes de que empiece')).toHaveValue('15');
  await shot(page, '03-reglas-con-tiempos');
});
