import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Tablero del puesto: la guardia elige con un toque qué entra (visita, proveedor, delivery, servicio
 * o personal de obra), si llega a pie o en vehículo, ve a quién se espera hoy, carga la invitación
 * cuando un vecino avisa por teléfono y mira los carriles y faciales del puesto.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const TOMAS = { email: 'tomas.puesto.tablero@example.com', name: 'Tomás Garita' };
const ROSA_EMAIL = 'rosa.puesto.tablero@example.com';
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

let tomas: { context: BrowserContext; page: Page };
let simulate: (value: string) => Promise<void>;

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown, as = headers) => {
    const res = await api.post(path, { data, headers: as });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };
  const communityId = (await post('/communities', { name: 'Los Robles del Tablero' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  const guardPost = await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Norte' });
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo;telefono',
      '41;Rosa Tablero;28444111;propietario;11 5555-4141',
      '42;Hugo Tablero;27444222;propietario;11 5555-4242',
    ].join('\n'),
  });
  const guard = await post(`${base}/members`, { email: TOMAS.email, fullName: TOMAS.name, role: 'guard' });
  await activate(base, guard.userId);
  const persons = await get(`${base}/persons?search=28444111`);
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: ROSA_EMAIL });
  await activate(base, access.userId);
  const rosa = { Authorization: `Bearer ${await apiToken(api, { email: ROSA_EMAIL, password: PASSWORD })}` };
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  const uf41 = lots.find((l) => l.code === '41')!.id;

  // Rosa invitó a Marta desde el portal para hoy.
  await post(
    `${base}/lots/${uf41}/authorizations`,
    { kind: 'single', guestName: 'Marta Invitada', date: today() },
    rosa,
  );

  // Un carril con cámara de patentes y un facial para los que llegan a pie.
  const camera = await post(`${base}/devices`, {
    guardPostId: guardPost.id,
    name: 'Carril 1',
    brand: 'hikvision',
    kind: 'plate_camera',
    direction: 'entry',
  });
  await post(`${base}/devices`, {
    guardPostId: guardPost.id,
    name: 'Facial peatonal',
    brand: 'zkteco',
    kind: 'face_terminal',
    direction: 'entry',
  });
  simulate = async (value: string) => {
    const api2 = await request.newContext({ baseURL: E2E_API_URL });
    const res = await api2.post(`${base}/devices/${camera.id}/simulate`, {
      data: { value },
      headers: { Authorization: `Bearer ${await apiToken(api2, SUPER_ADMIN)}` },
    });
    expect(res.ok(), await res.text()).toBe(true);
    await api2.dispose();
  };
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
const expected = (page: Page) => page.getByRole('region', { name: /Esperados hoy/ });
const inside = (page: Page) => page.getByRole('region', { name: /Adentro ahora/ });
const lanes = (page: Page) => page.getByRole('region', { name: 'Carriles y faciales' });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  tomas = await session(browser, TOMAS.email);
});

test.afterAll(async () => {
  await tomas?.context.close();
});

test('al tomar el puesto aparecen el tablero, los esperados de hoy y los carriles', async () => {
  const { page } = tomas;
  await nav(page).getByRole('link', { name: 'Puesto de guardia' }).click();
  await page.getByRole('button', { name: 'Tomar Garita Norte' }).click();
  const board = page.getByRole('region', { name: '¿Qué entra?' });
  for (const tile of ['Visita', 'Proveedor', 'Delivery', 'Servicio', 'Personal de obra']) {
    await expect(board.getByRole('button', { name: new RegExp(`^${tile}`) })).toBeVisible();
  }
  await expect(expected(page).getByRole('listitem')).toHaveCount(1);
  await expect(expected(page)).toContainText('Marta Invitada');
  await expect(expected(page)).toContainText('UF 41 · invitó Rosa Tablero');
  const equipment = lanes(page).getByRole('list', { name: 'Equipos del puesto' });
  await expect(equipment.getByRole('listitem')).toHaveCount(2);
  await expect(equipment.getByRole('listitem').filter({ hasText: 'Facial peatonal' })).toContainText(
    'Facial de entrada · Terminal facial',
  );
  await expect(equipment.getByRole('listitem').filter({ hasText: 'Carril 1' })).toContainText('Todavía no leyó nada.');
  await shot(page, '01-tablero-del-puesto');
});

test('un proveedor llega en camioneta y el vecino avisó por teléfono: la guardia carga la invitación', async () => {
  const { page } = tomas;
  await page.getByRole('button', { name: /^Proveedor/ }).click();
  await expect(page.getByRole('heading', { name: 'Visita sin aviso' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Proveedor' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'A pie' })).toBeChecked();
  await expect(page.getByLabel('Patente')).toHaveCount(0);
  await page.getByLabel('Nombre y apellido').fill('Gas del Sur Reparto');
  await page.getByLabel('Documento').fill('30.111.222');
  await page.getByRole('radio', { name: 'En vehículo' }).check();
  await page.getByLabel('Patente').fill('ae 123 fg');
  await page.getByLabel('Marca, modelo y color').fill('Camioneta Renault blanca');
  await page.getByLabel('UF a la que va').fill('42');
  await page.getByRole('button', { name: 'UF 42', exact: true }).click();
  await page.getByRole('button', { name: 'El vecino avisó por teléfono: cargar invitación' }).click();
  const who = page.getByRole('group', { name: '¿Quién de la UF 42 avisó por teléfono?' });
  await who.getByRole('radio', { name: /Hugo Tablero/ }).check();
  await shot(page, '02-aviso-por-telefono');
  await expect(page.getByRole('button', { name: 'Registrar ingreso', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cargar la invitación de hoy' }).click();

  await expect(page.getByRole('heading', { name: 'Ingreso de Gas del Sur Reparto' })).toBeVisible();
  await expect(page.getByText('Autorizado: proveedor con invitación de Hugo Tablero para la UF 42')).toBeVisible();
  await expect(page.getByText('La cargó la guardia porque Hugo Tablero avisó por teléfono.')).toBeVisible();
  await expect(page.getByLabel('Patente')).toHaveValue('AE123FG');
  await expect(page.getByLabel('Marca, modelo y color')).toHaveValue('Camioneta Renault blanca');
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso registrado: Gas del Sur Reparto, UF 42.' }),
  ).toBeVisible();
  const row = inside(page).getByRole('listitem').filter({ hasText: 'Gas del Sur Reparto' });
  await expect(row).toContainText('Proveedor · UF 42');
  await expect(row).toContainText('AE123FG Camioneta Renault blanca');
  await expect(inside(page)).toContainText('En vehículo 1');
});

test('la visita invitada desde el portal entra a pie con la invitación que encuentra la ficha', async () => {
  const { page } = tomas;
  await page.getByRole('button', { name: /^Visita/ }).click();
  await page.getByLabel('Nombre y apellido').fill('Marta Invitada');
  await page.getByLabel('UF a la que va').fill('41');
  await page.getByRole('button', { name: 'UF 41', exact: true }).click();
  const invitations = page.getByRole('region', { name: 'Invitaciones de hoy para la UF 41' });
  await expect(invitations).toContainText('La UF 41 tiene una invitación para hoy.');
  await expect(invitations).toContainText('Marta Invitada');
  await shot(page, '03-invitacion-de-la-uf');
  await invitations.getByRole('button', { name: 'Entra con la invitación de Marta Invitada' }).click();
  await expect(page.getByRole('heading', { name: 'Ingreso de Marta Invitada' })).toBeVisible();
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso registrado: Marta Invitada, UF 41.' }),
  ).toBeVisible();
  await expect(inside(page)).toContainText('A pie 1');
  await expect(inside(page).getByRole('listitem').filter({ hasText: 'Marta Invitada' })).toContainText('A pie');
  await expect(expected(page)).toContainText('No queda nadie por llegar con invitación hoy.');
});

test('el vecino avisa antes de que llegue el delivery: queda en esperados y entra con un toque', async () => {
  const { page } = tomas;
  await expected(page).getByRole('button', { name: 'Cargar el aviso de un vecino' }).click();
  const form = page.getByRole('form', { name: 'Aviso de un vecino por teléfono' });
  // El vecino llamó: la guardia lo busca por el teléfono que le aparece, como en la portería.
  await form.getByLabel('Vecino que avisó').fill('5555-4141');
  await form.getByRole('button', { name: 'Buscar vecino' }).click();
  await form.getByRole('button', { name: 'Avisó Rosa Tablero, UF 41' }).click();
  await expect(form).toContainText('Avisó Rosa Tablero, propietario de la UF 41');
  await form.getByLabel('Quién viene').fill('Pizzería La Esquina');
  await form.getByRole('radio', { name: 'Delivery' }).check();
  await form.getByRole('radio', { name: 'En vehículo' }).check();
  await form.getByLabel('Patente, si la sabe').fill('a123bcd');
  await shot(page, '04-cargar-el-aviso-de-un-vecino');
  await form.getByRole('button', { name: 'Cargar la invitación de hoy' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Invitación cargada: Pizzería La Esquina para la UF 41, avisó Rosa Tablero.' }),
  ).toBeVisible();
  const item = expected(page).getByRole('listitem').filter({ hasText: 'Pizzería La Esquina' });
  await expect(item).toContainText('Delivery · UF 41 · invitó Rosa Tablero');
  await expect(item).toContainText('Avisó por teléfono');

  await item.getByRole('button', { name: 'Registrar ingreso de Pizzería La Esquina' }).click();
  await expect(page.getByRole('heading', { name: 'Ingreso de Pizzería La Esquina' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'En vehículo' })).toBeChecked();
  await expect(page.getByLabel('Patente')).toHaveValue('A123BCD');
  await page.getByLabel('Marca, modelo y color').fill('Moto roja');
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso registrado: Pizzería La Esquina, UF 41.' }),
  ).toBeVisible();
  await expect(inside(page)).toContainText('En vehículo 2');
  await expect(page.getByLabel('Contadores del puesto')).toContainText('Visitas adentro3');
  await expect(page.getByLabel('Contadores del puesto')).toContainText('Vehículos adentro2');
});

test('personal de obra cambia la búsqueda para buscar al obrero', async () => {
  const { page } = tomas;
  await page.getByRole('button', { name: /^Personal de obra/ }).click();
  await expect(page.getByLabel('Obrero que entra')).toBeFocused();
  await expect(page.getByText('El puesto te muestra si su obra está en curso y su seguro vigente.')).toBeVisible();
});

test('lo que lee el carril aparece en su ficha con lo que decidió', async () => {
  const { page } = tomas;
  await simulate('ZZ999ZZ');
  const lane = lanes(page)
    .getByRole('list', { name: 'Equipos del puesto' })
    .getByRole('listitem')
    .filter({ hasText: 'Carril 1' });
  await expect(lane).toContainText('Decidí vos', { timeout: 10_000 });
  await expect(lane).toContainText('ZZ999ZZ');
  await shot(page, '05-carriles-y-faciales');
});
