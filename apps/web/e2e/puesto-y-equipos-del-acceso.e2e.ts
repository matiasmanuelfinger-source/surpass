import { APIRequestContext, Browser, BrowserContext, Page, Route, expect, request, test } from '@playwright/test';
import { fromHome, openNew } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Equipos del acceso: soporte da de alta una cámara de patentes y un lector de TAG en el puesto,
 * con sus datos de conexión, y los prueba con el simulador. La administración los ve y asigna un
 * TAG, pero no los da de alta. Con un guardia de turno, la patente de una residente abre sola; una
 * que no figura la decide el guardia, que la completa con «Asistir» (el ingreso queda registrado y la
 * barrera se abre) y también abre a mano. Un relé Shelly cableado al pulsador abre la barrera de
 * la cámara y las que el guardia abre a mano.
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

let sop: { context: BrowserContext; page: Page };
let lia: { context: BrowserContext; page: Page };
let nico: { context: BrowserContext; page: Page };
let communityId: string;
/** La clave del relé de barrera, para mirar las órdenes como las busca el agente. */
let relayKey = '';

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Las Garzas con Barrera' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita principal' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;patente', '61;Rosa Patente;24777111;propietario;AB123CD', '62;Teo Sintag;30111222;propietario;', '63;Ana Barrera;27333444;propietario;AC456DE'].join('\n'),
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

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const card = (page: Page, name: string) => page.getByRole('article', { name: `Equipo ${name}` });

type Connection = { host: string; port: string; username: string; password: string; model: string };

async function addDevice(page: Page, d: { name: string; kind: string; brand: string; connection?: Connection }) {
  const form = page.getByRole('form', { name: 'Dar de alta un equipo' });
  await form.getByLabel('Nombre', { exact: true }).fill(d.name);
  await form.getByLabel('Puesto').selectOption({ label: POST });
  await form.getByLabel('Tipo').selectOption({ label: d.kind });
  await form.getByLabel('Marca').selectOption({ label: d.brand });
  await form.getByLabel('Sentido').selectOption({ label: 'Entrada' });
  if (d.connection) {
    await form.getByLabel('IP o nombre en la red').fill(d.connection.host);
    await form.getByLabel('Puerto').fill(d.connection.port);
    await form.getByLabel('Usuario del equipo').fill(d.connection.username);
    await form.getByLabel('Clave del equipo').fill(d.connection.password);
    await form.getByLabel('Modelo').fill(d.connection.model);
  }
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
  sop = await session(browser, SUPER_ADMIN.email, SUPER_ADMIN.password);
  lia = await session(browser, LIA.email);
  await fromHome(lia.page, 'Padrón');
  nico = await session(browser, NICO.email);
  await expect(nico.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await sop?.context.close();
  await lia?.context.close();
  await nico?.context.close();
});

test('soporte da de alta los equipos del puesto con su conexión, y la clave se ve una sola vez', async () => {
  const { page } = sop;
  await page.goto(`/b/${communityId}/equipos`);
  await expect(page.getByRole('heading', { name: 'Equipos', level: 1 })).toBeVisible();
  await expect(page.getByText('No hay equipos')).toBeVisible();

  await addDevice(page, {
    name: 'Cámara entrada',
    kind: 'Cámara de patentes',
    brand: 'Dahua',
    connection: { host: '192.168.1.40', port: '80', username: 'admin', password: 'Dahua-1234', model: 'ITC237' },
  });
  await shot(page, '01-clave-del-equipo');
  await page.getByRole('button', { name: 'Ya la copié' }).click();
  await expect(page.getByRole('status', { name: 'Clave del equipo' })).toHaveCount(0);
  const camera = card(page, 'Cámara entrada');
  await expect(camera).toContainText('Cámara de patentes Dahua · Entrada · Garita principal');
  await expect(camera).toContainText('Conexión: 192.168.1.40:80, usuario admin, clave guardada, modelo ITC237');
  await expect(camera).not.toContainText('Dahua-1234');

  await addDevice(page, { name: 'Lector de TAG', kind: 'Lector de TAG', brand: 'ZKTeco' });
  await page.getByRole('button', { name: 'Ya la copié' }).click();
  await expect(card(page, 'Lector de TAG')).toContainText('Conexión: Sin datos de conexión.');
});

test('soporte corrige la conexión de un equipo sin volver a escribir la clave', async () => {
  const { page } = sop;
  const camera = card(page, 'Cámara entrada');
  await camera.getByRole('button', { name: 'Corregir la conexión' }).click();
  const form = page.getByRole('form', { name: 'Conexión de Cámara entrada' });
  await expect(form.getByLabel('IP o nombre en la red')).toHaveValue('192.168.1.40');
  await expect(form.getByLabel('Clave del equipo')).toHaveAttribute('placeholder', 'Sin cambios');
  await form.getByLabel('IP o nombre en la red').fill('http://192.168.1.41');
  await form.getByRole('button', { name: 'Guardar la conexión' }).click();
  await expect(form.getByRole('alert')).toContainText('Escribí la IP o el nombre del equipo, sin http:// ni espacios');
  await form.getByLabel('IP o nombre en la red').fill('192.168.1.41');
  await form.getByLabel('Número de serie').fill('5J0123PAZ');
  await form.getByRole('button', { name: 'Guardar la conexión' }).click();
  await expect(page.getByRole('status')).toContainText('Conexión de Cámara entrada guardada.');
  await expect(camera).toContainText(
    'Conexión: 192.168.1.41:80, usuario admin, clave guardada, modelo ITC237, serie 5J0123PAZ',
  );
  await shot(page, '02-conexion-del-equipo');
});

test('la administración ve los equipos pero no los da de alta ni ve cómo se entra', async () => {
  const { page } = lia;
  await nav(page).getByRole('link', { name: 'Equipos' }).click();
  await expect(page.getByRole('heading', { name: 'Equipos', level: 1 })).toBeVisible();
  await expect(page.getByText('Los da de alta y los configura soporte de SurPass.')).toBeVisible();
  await expect(page.getByRole('form', { name: 'Dar de alta un equipo' })).toHaveCount(0);
  await expect(card(page, 'Cámara entrada')).toContainText('Cámara de patentes Dahua');
  await expect(card(page, 'Cámara entrada')).not.toContainText('192.168.1.41');
  await expect(page.getByRole('form', { name: 'Simular una lectura en Cámara entrada' })).toHaveCount(0);
  await expect(card(page, 'Cámara entrada').getByRole('button')).toHaveCount(0);
});

test('la administración asigna un TAG a la patente de una residente', async () => {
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
  const { page } = sop;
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

  await simulate(sop.page, 'Cámara entrada', 'Patente', 'AB123CD');
  await expect(card(sop.page, 'Cámara entrada').getByRole('status')).toContainText('Abrió');
  await expect(card(sop.page, 'Cámara entrada').getByRole('status')).toContainText('Rosa Patente, UF 61.');
  await expect(reads.getByRole('listitem').first()).toContainText('Abrió');
  await expect(reads.getByRole('listitem').first()).toContainText('Rosa Patente');
  const latest = nico.page.getByRole('region', { name: 'Últimos movimientos' });
  await expect(latest).toContainText('Rosa Patente', { timeout: 10_000 });

  await simulate(sop.page, 'Lector de TAG', 'Número del TAG', 'FFFF0001');
  await expect(reads.getByRole('listitem').first()).toContainText('Decidí vos');
  await shot(nico.page, '03-puesto-con-equipos');
});

test('el guardia completa la lectura con «Asistir»: registra el ingreso y la barrera se abre', async () => {
  const { page } = nico;
  const panel = page.getByRole('region', { name: 'Carriles y faciales' });
  const reads = panel.getByRole('list', { name: 'Lecturas de los equipos' });
  // La búsqueda del TAG contesta tarde, después de la que hace el guardia: no tiene que pisarla.
  const slowTag = async (route: Route) => {
    if (route.request().postData()?.includes('FFFF0001')) await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  };
  await page.route('**/guard/lookup', slowTag);
  await reads.getByRole('button', { name: 'Asistir la lectura FFFF0001' }).click();
  await expect(page.getByLabel('Quién entra o sale')).toHaveValue('FFFF0001');
  const banner = page.getByRole('status', { name: 'Lectura que estás completando' });
  await expect(banner).toContainText('Completás la lectura de Lector de TAG (FFFF0001');

  // El TAG no es de nadie: el guardia busca a quien tiene adelante y registra su ingreso.
  await page.getByLabel('Quién entra o sale').fill('sintag');
  await page.getByLabel('Quién entra o sale').press('Enter');
  const person = page.getByRole('article').filter({ hasText: 'Teo Sintag' });
  await page.waitForTimeout(1800);
  await page.unroute('**/guard/lookup', slowTag);
  await person.getByRole('button', { name: 'Registrar ingreso de Teo Sintag' }).click();
  await shot(page, '04-asistir-la-lectura');
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Teo Sintag, UF 62.' })).toBeVisible();
  await expect(banner).toHaveCount(0);

  await expect(reads.getByRole('listitem').filter({ hasText: 'FFFF0001' })).toContainText('Entró Teo Sintag');
  await expect(reads.getByRole('button', { name: 'Asistir la lectura FFFF0001' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Últimos movimientos' })).toContainText('Teo Sintag');
});

test('dejar la lectura vuelve al puesto sin registrar nada', async () => {
  const { page } = nico;
  await simulate(sop.page, 'Lector de TAG', 'Número del TAG', 'FFFF0002');
  const reads = page.getByRole('region', { name: 'Carriles y faciales' }).getByRole('list', { name: 'Lecturas de los equipos' });
  await reads.getByRole('button', { name: 'Asistir la lectura FFFF0002' }).click();
  const banner = page.getByRole('status', { name: 'Lectura que estás completando' });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Dejar la lectura' }).click();
  await expect(banner).toHaveCount(0);
  await expect(reads.getByRole('button', { name: 'Asistir la lectura FFFF0002' })).toBeVisible();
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
  const { page } = sop;
  await page.reload();
  const device = card(page, 'Lector de TAG');
  await device.getByRole('button', { name: 'Dar de baja' }).click();
  await device.getByRole('button', { name: 'Sí, dar de baja' }).click();
  await expect(page.getByRole('status')).toContainText('Lector de TAG quedó dado de baja');
  await expect(card(page, 'Lector de TAG')).toContainText('Dado de baja');
  await expect(page.getByRole('form', { name: 'Simular una lectura en Lector de TAG' })).toHaveCount(0);
  await shot(page, '05-equipos');
  await card(page, 'Lector de TAG').getByRole('button', { name: 'Volver a poner en servicio' }).click();
  await expect(page.getByRole('form', { name: 'Simular una lectura en Lector de TAG' })).toBeVisible();
});

test('soporte da de alta un relé Shelly con el nombre de cada barrera', async () => {
  const { page } = sop;
  await openNew(page, 'Dar de alta un equipo');
  const form = page.getByRole('form', { name: 'Dar de alta un equipo' });
  await form.getByLabel('Nombre', { exact: true }).fill('Shelly de la garita');
  await form.getByLabel('Puesto').selectOption({ label: POST });
  await form.getByLabel('Tipo').selectOption({ label: 'Relé de barrera' });
  // El relé no mira un sentido ni se elige la marca: es un Shelly.
  await expect(form.getByLabel('Sentido')).toHaveCount(0);
  await expect(form.getByLabel('Marca')).toHaveCount(0);
  await form.getByLabel('Modelo').selectOption({ label: 'Shelly Pro 2 (2 barreras)' });
  await form.getByLabel('Canal 1').fill('Entrada propietarios');
  await form.getByLabel('Canal 2').fill('Salida');
  await form.getByLabel('IP o nombre en la red').fill('192.168.1.60');
  await shot(page, '06-alta-del-rele');
  await form.getByRole('button', { name: 'Dar de alta el equipo' }).click();
  const key = page.getByRole('status', { name: 'Clave del equipo' });
  await expect(key).toContainText('Shelly de la garita');
  await expect(key).toContainText('abrí agregar-equipo');
  relayKey = (await key.locator('code').textContent()) ?? '';
  expect(relayKey).toMatch(/^sp\./);
  await page.getByRole('button', { name: 'Ya la copié' }).click();
  const relay = card(page, 'Shelly de la garita');
  await expect(relay).toContainText('Relé de barrera Shelly · Garita principal');
  await expect(relay).toContainText('Barreras: 1. Entrada propietarios · 2. Salida');
  await expect(relay).toContainText('modelo Shelly Pro 2');
  await expect(page.getByRole('form', { name: 'Simular una lectura en Shelly de la garita' })).toHaveCount(0);
});

test('soporte elige qué barrera abre la cámara: la lectura que abre manda la orden al relé', async () => {
  const { page } = sop;
  const camera = card(page, 'Cámara entrada');
  await expect(camera).toContainText('Abre la barrera con su propio relé.');
  const wiring = page.getByRole('form', { name: 'Qué barrera abre Cámara entrada' });
  await wiring.getByLabel('Abre la barrera con').selectOption({ label: 'Shelly de la garita, canal 1 (Entrada propietarios)' });
  await wiring.getByRole('button', { name: 'Guardar la barrera' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Cámara entrada abre la barrera con Shelly de la garita, canal 1.',
  );
  await expect(camera).toContainText('Abre la barrera con Shelly de la garita, canal 1 (Entrada propietarios).');
  await shot(page, '07-camara-con-rele');

  await simulate(page, 'Cámara entrada', 'Patente', 'AC456DE');
  await expect(camera.getByRole('status')).toContainText('Abrió');
  await expect(camera.getByRole('status')).toContainText('Ana Barrera, UF 63.');
  const agent = await request.newContext({ baseURL: E2E_API_URL });
  const orders = await agent.get('/device-agent/commands', { headers: { 'x-device-key': relayKey } });
  expect(await orders.json()).toEqual([expect.objectContaining({ action: 'open', channel: 1 })]);
  await agent.dispose();
});

test('el guardia ve las barreras del relé y abre la salida a mano, con motivo', async () => {
  const { page } = nico;
  await page.reload();
  const panel = page.getByRole('region', { name: 'Carriles y faciales' });
  await expect(panel.getByRole('list', { name: 'Equipos del puesto' })).toContainText('Barrera · Shelly de la garita, canal 2');
  await expect(panel).toContainText('abre Entrada propietarios');
  await panel.getByRole('button', { name: 'Abrir Salida' }).click();
  const form = panel.getByRole('form', { name: 'Abrir Salida' });
  await form.getByLabel('Por qué abrís Salida').fill('Camión de residuos');
  await shot(page, '08-puesto-abre-la-barrera');
  await form.getByRole('button', { name: 'Abrir la barrera' }).click();
  await expect(panel.getByRole('status')).toContainText('Se mandó la orden de abrir: Salida.');
  const agent = await request.newContext({ baseURL: E2E_API_URL });
  const orders = await agent.get('/device-agent/commands', { headers: { 'x-device-key': relayKey } });
  expect(await orders.json()).toEqual([expect.objectContaining({ channel: 2, reason: 'Camión de residuos' })]);
  await agent.dispose();
});

test('cada equipo dice si el agente del barrio está conectado, y el guardia ve cuál no abre solo', async () => {
  // El relé ya habló con SurPass (se buscaron sus órdenes con su clave); la cámara, nunca.
  const { page } = sop;
  await page.reload();
  await expect(card(page, 'Shelly de la garita')).toContainText('Conectado con el agente del barrio');
  await expect(card(page, 'Cámara entrada')).toContainText('El agente del barrio todavía no se conectó');
  await shot(page, '09-equipos-con-el-agente');

  const guard = nico.page;
  await guard.reload();
  const lanes = guard.getByRole('region', { name: 'Carriles y faciales' }).getByRole('list', { name: 'Equipos del puesto' });
  await expect(lanes.getByRole('listitem').filter({ hasText: 'Cámara entrada' })).toContainText(
    'Sin conexión con el agente: no abre solo',
  );
  await expect(lanes.getByRole('listitem').filter({ hasText: 'Barrera · Shelly de la garita, canal 2' })).not.toContainText(
    'Sin conexión',
  );
  await shot(guard, '10-puesto-sin-agente');
});
