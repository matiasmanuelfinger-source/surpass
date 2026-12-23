import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { barrier } from './pictures';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Pedidos y reclamos: una vecina avisa desde el portal que pierde agua la vereda de su UF. La
 * intendencia lo toma y le contesta, la vecina responde, y la administración lo da por resuelto;
 * cerrado, la vecina ya no escribe ahí. Otro pedido se rechaza con su motivo.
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
const PIA = { email: 'pia.pedidos@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.pedidos@example.com' };
const IVAN = { name: 'Iván Intendente', email: 'ivan.pedidos@example.com' };
const LEAK = 'Pierde agua la vereda';
const NOISE = 'Ruidos de obra el domingo';

let pia: { context: BrowserContext; page: Page };
let ada: { context: BrowserContext; page: Page };
let ivan: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };
  const communityId = (await post('/communities', { name: 'Los Pinos del Reclamo' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo', '91;Pía Propietaria;29666111;propietario'].join('\n'),
  });
  for (const [who, role] of [
    [ADA, 'community_admin'],
    [IVAN, 'maintenance'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const persons = await (await api.get(`${base}/persons?search=29666111`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: PIA.email });
  await activate(base, access.userId);
}

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const conversation = (page: Page) => page.getByRole('list', { name: 'Conversación' });

const newRequest = (page: Page) => page.getByRole('form', { name: 'Nuevo pedido o reclamo' });

async function reply(page: Page, message: string, status?: string, withPhoto = false) {
  const form = page.getByRole('form', { name: 'Responder' });
  await form.getByLabel('Mensaje').fill(message);
  if (status) await form.getByLabel('Estado').selectOption({ label: status });
  if (withPhoto) {
    await form.getByLabel('Archivo de la foto').setInputFiles({ name: 'arreglo.png', mimeType: 'image/png', buffer: barrier() });
    await expect(form.getByAltText('Foto 1 del mensaje')).toBeVisible();
  }
  await form.getByRole('button', { name: 'Enviar' }).click();
  await expect(conversation(page)).toContainText(message);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  pia = await session(browser, PIA.email);
  await fromHome(pia.page, 'Invitaciones');
  ada = await session(browser, ADA.email);
  await fromHome(ada.page, 'Padrón');
});

test.afterAll(async () => {
  await pia?.context.close();
  await ada?.context.close();
  await ivan?.context.close();
});

test('la vecina abre un pedido desde el portal y lo ve abierto', async () => {
  const { page } = pia;
  await nav(page).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  await expect(page.getByRole('heading', { name: 'Pedidos y reclamos', level: 1 })).toBeVisible();
  await expect(page.getByText('Todavía no escribiste ningún pedido')).toBeVisible();
  const form = newRequest(page);
  await form.getByLabel('Tipo').selectOption({ label: 'Mantenimiento' });
  await form.getByLabel('Asunto').fill(LEAK);
  await form.getByLabel('Qué pasa').fill('Sale agua de la tapa del medidor desde anoche.');
  await form.getByLabel('Archivo de la foto').setInputFiles({ name: 'medidor.png', mimeType: 'image/png', buffer: barrier() });
  await expect(form.getByAltText('Foto 1 del pedido')).toBeVisible();
  await shot(page, '01-vecina-escribe-pedido');
  await form.getByRole('button', { name: 'Enviar el pedido' }).click();
  await expect(page.getByRole('status')).toContainText(`Tu pedido «${LEAK}» le llegó a la administración.`);
  const item = page.getByRole('article', { name: `Pedido ${LEAK}` });
  await expect(item).toContainText('Abierto');
  await expect(item).toContainText('Mantenimiento, UF 91');

  await form.getByLabel('Tipo').selectOption({ label: 'Convivencia' });
  await form.getByLabel('Asunto').fill(NOISE);
  await form.getByLabel('Qué pasa').fill('El vecino de atrás trabaja con amoladora los domingos a la mañana.');
  await form.getByRole('button', { name: 'Enviar el pedido' }).click();
  await expect(page.getByRole('article', { name: `Pedido ${NOISE}` })).toBeVisible();
});

test('la administración fija los plazos de respuesta por tipo', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  await page.getByRole('link', { name: 'Plazos de respuesta' }).click();
  const form = page.getByRole('form', { name: 'Plazos de respuesta' });
  await form.getByLabel('Mantenimiento (horas)').fill('48');
  await form.getByLabel('Seguridad (horas)').fill('2');
  await form.getByRole('button', { name: 'Guardar los plazos' }).click();
  await expect(form.getByRole('status')).toHaveText('Guardaste los plazos de respuesta.');
  await page.reload();
  await expect(form.getByLabel('Mantenimiento (horas)')).toHaveValue('48');
  await shot(page, '01b-plazos-de-respuesta');
  await form.getByLabel('Seguridad (horas)').fill('1,5');
  await form.getByRole('button', { name: 'Guardar los plazos' }).click();
  await expect(form.getByRole('alert')).toContainText('horas enteras');
});

test('la intendencia entra directo a la bandeja, lo toma y contesta', async ({ browser }) => {
  ivan = await session(browser, IVAN.email);
  const { page } = ivan;
  await expect(page.getByRole('heading', { name: 'Pedidos y reclamos', level: 1 })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: LEAK });
  await expect(row).toContainText('91');
  await expect(row).toContainText('Pía Propietaria');
  await expect(row).toContainText('Abierto');
  await shot(page, '02-bandeja-de-la-intendencia');
  await row.getByRole('link', { name: LEAK }).click();
  await expect(page.getByRole('heading', { name: LEAK, level: 1 })).toBeVisible();
  await expect(page.getByText('Sale agua de la tapa del medidor desde anoche.')).toBeVisible();
  // Es de mantenimiento: hay 48 horas para contestar.
  await expect(page.getByRole('note').filter({ hasText: 'Hay que contestar antes del' })).toBeVisible();
  // La foto que mandó la vecina se ve en la conversación y se abre desde la API.
  const photo = conversation(page).getByAltText('Foto 1 del pedido');
  await expect(photo).toBeVisible();
  expect(await photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await reply(page, 'Mañana a la mañana pasa el plomero.', 'En curso');
  await expect(page.getByText('En curso', { exact: true }).first()).toBeVisible();
  await expect(conversation(page)).toContainText('Iván Intendente');
  await expect(conversation(page)).toContainText('Pasó a En curso');
  await expect(page.getByText('Hay que contestar antes del')).toHaveCount(0);
});

test('la vecina ve la respuesta y contesta, sin poder cambiar el estado', async () => {
  const { page } = pia;
  await page.reload();
  const item = page.getByRole('article', { name: `Pedido ${LEAK}` });
  await expect(item).toContainText('En curso');
  await item.getByRole('link', { name: LEAK }).click();
  await expect(page.getByRole('heading', { name: LEAK, level: 1 })).toBeVisible();
  await expect(conversation(page)).toContainText('Mañana a la mañana pasa el plomero.');
  await expect(page.getByRole('form', { name: 'Responder' }).getByLabel('Estado')).toHaveCount(0);
  await reply(page, 'Perfecto, estoy desde las 9.');
  await expect(conversation(page)).toContainText('Pía Propietaria');
  await shot(page, '03-conversacion-de-la-vecina');
});

test('la administración le asigna un pedido a la intendencia y él lo ve en los suyos', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  await expect(page.getByRole('row').filter({ hasText: NOISE })).toContainText('Sin asignar');
  await page.getByRole('row').filter({ hasText: NOISE }).getByRole('link', { name: NOISE }).click();
  const form = page.getByRole('form', { name: 'Asignar el pedido' });
  await form.getByLabel('Lo atiende').selectOption({ label: IVAN.name });
  await form.getByRole('button', { name: 'Asignar' }).click();
  await expect(form.getByLabel('Lo atiende')).toHaveValue(/.+/);
  await shot(page, '05-asignar-pedido');

  const intendente = ivan.page;
  await nav(intendente).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  await intendente.getByRole('link', { name: 'Asignados a mí' }).click();
  const mine = intendente.getByRole('row').filter({ hasText: NOISE });
  await expect(mine).toContainText(IVAN.name);
  await expect(intendente.getByRole('row').filter({ hasText: LEAK })).toHaveCount(0);
  await shot(intendente, '06-asignados-a-mi');

  await pia.page.getByRole('link', { name: 'Volver a los pedidos' }).click();
  await pia.page.getByRole('article', { name: `Pedido ${NOISE}` }).getByRole('link', { name: NOISE }).click();
  await expect(pia.page.getByText(`Lo atiende ${IVAN.name}.`)).toBeVisible();
  await pia.page.getByRole('link', { name: 'Volver a los pedidos' }).click();
  await pia.page.getByRole('article', { name: `Pedido ${LEAK}` }).getByRole('link', { name: LEAK }).click();
});

test('la administración lo da por resuelto y la vecina ya no escribe ahí', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  await page.getByRole('row').filter({ hasText: LEAK }).getByRole('link', { name: LEAK }).click();
  await reply(page, 'Se cambió la junta del medidor.', 'Resuelto', true);
  const photo = conversation(page).getByAltText('Foto 1 del mensaje');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('form', { name: 'Responder' }).getByAltText('Foto 1 del mensaje')).toHaveCount(0);
  await expect(page.getByText('Este pedido está cerrado.')).toBeVisible();
  await expect(page.getByRole('form', { name: 'Responder' }).getByLabel('Estado')).toBeVisible();
  await shot(page, '04-pedido-resuelto');

  await nav(page).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  await expect(page.getByRole('row').filter({ hasText: LEAK })).toHaveCount(0);
  await page.getByRole('link', { name: 'Todos' }).click();
  await expect(page.getByRole('row').filter({ hasText: LEAK })).toContainText('Resuelto');

  const resident = pia.page;
  await resident.reload();
  await expect(resident.getByText('Este pedido está cerrado. Si el problema sigue, abrí uno nuevo.')).toBeVisible();
  await expect(resident.getByRole('form', { name: 'Responder' })).toHaveCount(0);
  await expect(conversation(resident).getByAltText('Foto 1 del mensaje')).toBeVisible();
});

test('un pedido rechazado lleva su motivo y la vecina lo lee', async () => {
  const { page } = ada;
  await page.getByRole('link', { name: 'Pendientes' }).click();
  await page.getByRole('row').filter({ hasText: NOISE }).getByRole('link', { name: NOISE }).click();
  await reply(page, 'Es una obra con permiso: puede trabajar los domingos de 9 a 13.', 'Rechazado');

  const resident = pia.page;
  await nav(resident).getByRole('link', { name: 'Pedidos y reclamos' }).click();
  const item = resident.getByRole('article', { name: `Pedido ${NOISE}` });
  await expect(item).toContainText('Rechazado');
  await item.getByRole('link', { name: NOISE }).click();
  await expect(conversation(resident)).toContainText('Es una obra con permiso');
  await expect(conversation(resident)).toContainText('Pasó a Rechazado');
});
