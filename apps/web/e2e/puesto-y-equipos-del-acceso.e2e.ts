import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Equipos del acceso: la administración da de alta una cámara de patentes y un lector de TAG en el
 * puesto, asigna un TAG y prueba los equipos con el simulador. Con un guardia de turno, la patente
 * de una residente abre sola; una que no figura la decide el guardia, que también abre a mano.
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
const LIA = { name: 'Lía Administradora', email: 'lia.equipos@example.com' };
const NICO = { name: 'Nico Guardia', email: 'nico.equipos@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const POST = 'Garita principal (Acceso principal)';

let lia: { context: BrowserContext; page: Page };
let nico: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const communityId = (await post('/communities', { name: 'Las Garzas con Barrera' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita principal' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;patente', '61;Rosa Patente;24777111;propietario;AB123CD'].join('\n'),
  });
  for (const [who, role] of [
    [LIA, 'community_admin'],
    [NICO, 'guard'],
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
const card = (page: Page, name: string) => page.getByRole('article', { name: `Equipo ${name}` });

async function addDevice(page: Page, d: { name: string; kind: string; brand: string }) {
  const form = page.getByRole('form', { name: 'Dar de alta un equipo' });
  await form.getByLabel('Nombre').fill(d.name);
  await form.getByLabel('Puesto').selectOption({ label: POST });
  await form.getByLabel('Tipo').selectOption({ label: d.kind });
  await form.getByLabel('Marca').selectOption({ label: d.brand });
  await form.getByLabel('Sentido').selectOption({ label: 'Entrada' });
  await form.getByRole('button', { name: 'Dar de alta el equipo' }).click();
  const key = page.getByRole('status', { name: 'Clave del equipo' });
  await expect(key).toContainText(d.name);
  await expect(key.locator('code')).toHaveText(/^sp\./);
}

async function simulate(page: Page, device: string, label: string, value: string) {
  const form = page.getByRole('form', { name: `Simular una lectura en ${device}` });
  await form.getByLabel(label).fill(value);
  await form.getByRole('button', { name: 'Simular lectura' }).click();
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  lia = await session(browser, LIA.email);
  await expect(lia.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  nico = await session(browser, NICO.email);
  await expect(nico.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await lia?.context.close();
  await nico?.context.close();
});

test('la administración da de alta los equipos del puesto y la clave se ve una sola vez', async () => {
  const { page } = lia;
  await nav(page).getByRole('link', { name: 'Equipos' }).click();
  await expect(page.getByRole('heading', { name: 'Equipos', level: 1 })).toBeVisible();
  await expect(page.getByText('No hay equipos')).toBeVisible();

  await addDevice(page, { name: 'Cámara entrada', kind: 'Cámara de patentes', brand: 'Dahua' });
  await shot(page, '01-clave-del-equipo');
  await page.getByRole('button', { name: 'Ya la copié' }).click();
  await expect(page.getByRole('status', { name: 'Clave del equipo' })).toHaveCount(0);
  await expect(card(page, 'Cámara entrada')).toContainText('Cámara de patentes Dahua · Entrada · Garita principal');

  await addDevice(page, { name: 'Lector de TAG', kind: 'Lector de TAG', brand: 'ZKTeco' });
  await page.getByRole('button', { name: 'Ya la copié' }).click();
});

test('asigna un TAG a la patente de una residente', async () => {
  const { page } = lia;
  const form = page.getByRole('form', { name: 'Asignar un TAG' });
  await form.getByLabel('Patente').fill('ab 123 cd');
  await form.getByLabel('Número del TAG').fill('e2001234');
  await form.getByRole('button', { name: 'Asignar el TAG' }).click();
  await expect(page.getByRole('status')).toContainText('TAG E2001234 asignado a la patente AB123CD.');
  await expect(page.getByRole('row').filter({ hasText: 'E2001234' })).toContainText('Rosa Patente');

  await form.getByLabel('Patente').fill('QQ000QQ');
  await form.getByLabel('Número del TAG').fill('ABCD01');
  await form.getByRole('button', { name: 'Asignar el TAG' }).click();
  await expect(form.getByRole('alert')).toContainText('Ninguna UF tiene un vehículo con la patente QQ000QQ.');
});

test('sin un guardia de turno, el simulador muestra que la barrera no se abre sola', async () => {
  const { page } = lia;
  await simulate(page, 'Cámara entrada', 'Patente', 'AB123CD');
  await expect(card(page, 'Cámara entrada').getByRole('status')).toContainText('Sin guardia');
  await expect(card(page, 'Cámara entrada').getByRole('status')).toContainText(
    'No hay un guardia de turno en este puesto: la barrera no se abre sola.',
  );
});

test('con el guardia de turno, la patente de la residente abre y la desconocida la decide el guardia', async () => {
  await nico.page.getByRole('button', { name: 'Tomar Garita principal' }).click();
  const panel = nico.page.getByRole('region', { name: 'Carriles y faciales' });
  await expect(panel).toBeVisible();
  const reads = panel.getByRole('list', { name: 'Lecturas de los equipos' });
  // Quien toma el puesto ve también lo que leyeron los equipos mientras no había nadie.
  await expect(reads.getByRole('listitem').first()).toContainText('Sin guardia');

  await simulate(lia.page, 'Cámara entrada', 'Patente', 'AB123CD');
  await expect(card(lia.page, 'Cámara entrada').getByRole('status')).toContainText('Abrió');
  await expect(card(lia.page, 'Cámara entrada').getByRole('status')).toContainText('Rosa Patente, UF 61.');
  await expect(reads.getByRole('listitem').first()).toContainText('Abrió');
  await expect(reads.getByRole('listitem').first()).toContainText('Rosa Patente');
  const latest = nico.page.getByRole('region', { name: 'Últimos movimientos' });
  await expect(latest).toContainText('Rosa Patente', { timeout: 10_000 });

  await simulate(lia.page, 'Lector de TAG', 'Número del TAG', 'FFFF0001');
  await expect(reads.getByRole('listitem').first()).toContainText('Decidí vos');
  await shot(nico.page, '02-puesto-con-equipos');
  await nico.page.getByRole('button', { name: 'Buscar FFFF0001' }).click();
  await expect(nico.page.getByLabel('Quién entra o sale')).toHaveValue('FFFF0001');
});

test('el guardia abre la barrera a mano con un motivo', async () => {
  const { page } = nico;
  const panel = page.getByRole('region', { name: 'Carriles y faciales' });
  await panel.getByRole('button', { name: 'Abrir Cámara entrada' }).click();
  const form = panel.getByRole('form', { name: 'Abrir Cámara entrada' });
  await expect(form.getByRole('button', { name: 'Abrir la barrera' })).toBeDisabled();
  await form.getByLabel('Por qué abrís Cámara entrada').fill('Ambulancia');
  await form.getByRole('button', { name: 'Abrir la barrera' }).click();
  await expect(panel.getByRole('status')).toContainText('Se mandó la orden de abrir: Cámara entrada.');
});

test('un equipo dado de baja deja de recibir lecturas y se puede volver a poner en servicio', async () => {
  const { page } = lia;
  await page.reload();
  const device = card(page, 'Lector de TAG');
  await device.getByRole('button', { name: 'Dar de baja' }).click();
  await device.getByRole('button', { name: 'Sí, dar de baja' }).click();
  await expect(page.getByRole('status')).toContainText('Lector de TAG quedó dado de baja');
  await expect(card(page, 'Lector de TAG')).toContainText('Dado de baja');
  await expect(page.getByRole('form', { name: 'Simular una lectura en Lector de TAG' })).toHaveCount(0);
  await shot(page, '03-equipos');
  await card(page, 'Lector de TAG').getByRole('button', { name: 'Volver a poner en servicio' }).click();
  await expect(page.getByRole('form', { name: 'Simular una lectura en Lector de TAG' })).toBeVisible();
});
