import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Sectores del barrio: la administración arma el gimnasio y la sauna con quiénes entran, días y
 * horario; soporte da de alta el facial del gimnasio en ese sector y lo prueba con el simulador;
 * el jefe de seguridad deja a una vecina y a toda una UF sin entrar al gimnasio, el facial no les
 * abre, y al levantar el bloqueo vuelve a abrir. La administración da de baja la sauna y la reactiva.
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
const BETO = { name: 'Beto Administrador', email: 'beto.sectores@example.com' };
const JUANA = { name: 'Juana Jefa', email: 'juana.sectores@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const FACIAL = 'Facial del gimnasio';
const GEMA = '25111001';
const PIA = '25111003';
const EMPLEADO = '25111004';
const IVO = '25111005';

let sop: { context: BrowserContext; page: Page };
let beto: { context: BrowserContext; page: Page };
let juana: { context: BrowserContext; page: Page };
let communityId: string;

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const call = async (method: 'get' | 'post', path: string, data?: unknown) => {
    const res = await api[method](path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await call('post', '/communities', { name: 'Los Robles con Sectores' })).id;
  const base = `/communities/${communityId}`;
  const gate = await call('post', `${base}/gates`, { name: 'Acceso principal' });
  await call('post', `${base}/gates/${gate.id}/posts`, { name: 'Garita principal' });
  await call('post', `${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      `81;Gema Gimnasio;${GEMA};propietario`,
      '81;Lalo Gimnasio;25111002;conviviente',
      `82;Pia Prohibida;${PIA};propietario`,
      `83;Ezequiel Empleado;${EMPLEADO};empleado`,
      `84;Ivo Vecino;${IVO};propietario`,
    ].join('\n'),
  });
  for (const [who, role] of [
    [BETO, 'community_admin'],
    [JUANA, 'security_chief'],
  ] as const) {
    const member = await call('post', `${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await call('post', `${base}/members/${member.userId}/activation-link`, {});
    await call('post', '/auth/activate', { token: link.token, password: PASSWORD });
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
const sector = (page: Page, name: string) => page.getByRole('article', { name: `Sector ${name}` });
const facial = (page: Page) => page.getByRole('article', { name: `Equipo ${FACIAL}` });

/** Soporte simula que el facial del gimnasio reconoce a alguien y devuelve lo que pasó. */
async function read(document: string) {
  const { page } = sop;
  await page.goto(`/b/${communityId}/equipos`);
  const form = facial(page).getByRole('form', { name: `Simular una lectura en ${FACIAL}` });
  await form.getByLabel('DNI de la persona reconocida').fill(document);
  await form.getByRole('button', { name: 'Simular lectura' }).click();
  return facial(page).getByRole('status');
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  sop = await session(browser, SUPER_ADMIN.email, SUPER_ADMIN.password);
  beto = await session(browser, BETO.email);
  await expect(beto.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  juana = await session(browser, JUANA.email);
});

test.afterAll(async () => {
  await sop?.context.close();
  await beto?.context.close();
  await juana?.context.close();
});

test('la administración arma el gimnasio y la sauna', async () => {
  const { page } = beto;
  await nav(page).getByRole('link', { name: 'Sectores' }).click();
  await expect(page.getByRole('heading', { name: 'Sectores', level: 1 })).toBeVisible();
  await expect(page.getByText('Todavía no hay sectores')).toBeVisible();

  const form = page.getByRole('form', { name: 'Armar un sector' });
  await form.getByLabel('Nombre del sector').fill('Gimnasio');
  await form.getByRole('button', { name: 'Armar el sector' }).click();
  await expect(page.getByRole('status')).toContainText('Gimnasio quedó armado');
  const gym = sector(page, 'Gimnasio');
  await expect(gym).toContainText('Los residentes · Todos los días, todo el día');
  await expect(gym).toContainText('Sin equipos todavía');

  await form.getByLabel('Nombre del sector').fill('Sauna');
  await form.getByLabel('Abre (opcional)').fill('10:00');
  await form.getByLabel('Cierra (opcional)').fill('20:00');
  await form.getByRole('checkbox', { name: 'Convivientes' }).uncheck();
  await form.getByRole('checkbox', { name: 'Inquilinos' }).uncheck();
  for (const day of ['Sáb', 'Dom']) await form.getByRole('checkbox', { name: day }).uncheck();
  await form.getByRole('button', { name: 'Armar el sector' }).click();
  await expect(sector(page, 'Sauna')).toContainText('Propietarios · Lunes a viernes, de 10:00 a 20:00');

  // El nombre de un sector en servicio no se repite.
  await form.getByLabel('Nombre del sector').fill('gimnasio');
  await form.getByRole('button', { name: 'Armar el sector' }).click();
  await expect(form.getByRole('alert')).toContainText('Ya hay un sector en servicio con ese nombre.');
});

test('soporte da de alta el facial en el gimnasio y abre a una vecina', async () => {
  const { page } = sop;
  await page.goto(`/b/${communityId}/equipos`);
  const form = page.getByRole('form', { name: 'Dar de alta un equipo' });
  await form.getByLabel('Nombre', { exact: true }).fill(FACIAL);
  await form.getByLabel('Puesto o sector').selectOption({ label: 'Sector: Gimnasio' });
  await form.getByLabel('Tipo').selectOption({ label: 'Terminal facial' });
  await form.getByLabel('Marca').selectOption({ label: 'Hikvision' });
  await form.getByLabel('Sentido').selectOption({ label: 'Entrada' });
  await form.getByRole('button', { name: 'Dar de alta el equipo' }).click();
  await expect(page.getByRole('status', { name: 'Clave del equipo' })).toContainText(FACIAL);
  await expect(facial(page)).toContainText('Sector Gimnasio');

  // La misma lectura dentro de un minuto de una apertura cuenta como repetida: por eso cada
  // prueba lee a alguien distinto.
  const result = await read(IVO);
  await expect(result).toContainText('Abrió');
  await expect(result).toContainText('Ivo Vecino, UF 84.');
  await expect(result).toContainText('Entró a Gimnasio');

  // Un empleado del padrón no es para el gimnasio: el sector es de los residentes.
  const refused = await read(EMPLEADO);
  await expect(refused).toContainText('Bloqueado');
  await expect(refused).toContainText('Gimnasio no es para empleados: es para residentes.');
});

test('el jefe de seguridad bloquea a una vecina y a una UF en el gimnasio', async () => {
  const { page } = juana;
  await page.goto(`/b/${communityId}/sectores`);
  await expect(page.getByRole('form', { name: 'Armar un sector' })).toHaveCount(0);
  const gym = sector(page, 'Gimnasio');
  await expect(gym).toContainText(`Equipos: ${FACIAL} (Terminal facial Hikvision, entrada)`);
  await expect(gym).toContainText('Nadie tiene bloqueado Gimnasio.');

  await gym.getByRole('button', { name: 'Bloquear en Gimnasio' }).click();
  let form = gym.getByRole('form', { name: 'Bloquear en Gimnasio' });
  await form.getByLabel('UF').selectOption({ label: '81' });
  await form.getByLabel('A quién').selectOption({ label: 'Gema Gimnasio (propietario)' });
  await form.getByLabel('Motivo').fill('Debe la cuota del gimnasio');
  await form.getByRole('button', { name: 'Bloquear la entrada a Gimnasio' }).click();
  await expect(page.getByRole('status')).toContainText('Gema Gimnasio no puede entrar a Gimnasio');
  const blocks = gym.getByRole('list', { name: 'Bloqueos vigentes en Gimnasio' });
  await expect(blocks.getByRole('listitem', { name: 'Bloqueo de Gema Gimnasio' })).toContainText(
    'Debe la cuota del gimnasio',
  );

  await gym.getByRole('button', { name: 'Bloquear en Gimnasio' }).click();
  form = gym.getByRole('form', { name: 'Bloquear en Gimnasio' });
  await form.getByLabel('UF').selectOption({ label: '82' });
  await form.getByLabel('A quién').selectOption({ label: 'Toda la UF 82' });
  await form.getByLabel('Motivo').fill('Rompieron una máquina');
  await form.getByRole('button', { name: 'Bloquear la entrada a Gimnasio' }).click();
  await expect(blocks.getByRole('listitem', { name: 'Bloqueo de Toda la UF 82' })).toBeVisible();
  await expect(gym.getByText('2 bloqueos')).toBeVisible();
  await shot(page, '01-sector-con-bloqueos');
});

test('el facial no les abre a las bloqueadas y a la conviviente sí', async () => {
  let result = await read(GEMA);
  await expect(result).toContainText('Bloqueado');
  await expect(result).toContainText('No puede entrar a Gimnasio: Debe la cuota del gimnasio.');

  result = await read(PIA);
  await expect(result).toContainText('Su UF no puede entrar a Gimnasio: Rompieron una máquina.');

  // El bloqueo es de Gema, no de su UF: Lalo, de la misma UF, entra.
  result = await read('25111002');
  await expect(result).toContainText('Entró a Gimnasio');
  await shot(sop.page, '02-facial-del-sector');
});

test('el jefe de seguridad levanta el bloqueo y el facial vuelve a abrir', async () => {
  const { page } = juana;
  await page.goto(`/b/${communityId}/sectores`);
  const gym = sector(page, 'Gimnasio');
  const gema = gym.getByRole('listitem', { name: 'Bloqueo de Gema Gimnasio' });
  await gema.getByRole('button', { name: 'Levantar el bloqueo' }).click();
  await gema.getByLabel('Por qué se levanta').fill('Pagó la cuota');
  await gema.getByRole('button', { name: 'Levantar el bloqueo de Gema Gimnasio' }).click();
  await expect(page.getByRole('status')).toContainText('Se levantó el bloqueo de Gema Gimnasio');
  await expect(gym.getByText('1 bloqueo', { exact: true })).toBeVisible();

  // Las lecturas del sector quedan a la vista de quien lo cuida.
  await gym.getByText('Últimas lecturas').click();
  const reads = gym.getByRole('table', { name: 'Lecturas de Gimnasio' });
  await expect(reads.getByRole('row', { name: /Pia Prohibida/ })).toContainText('Bloqueado');

  const result = await read(GEMA);
  await expect(result).toContainText('Entró a Gimnasio');
});

test('la administración corrige, da de baja y reactiva la sauna', async () => {
  const { page } = beto;
  await page.goto(`/b/${communityId}/sectores`);
  let sauna = sector(page, 'Sauna');
  await sauna.getByRole('button', { name: 'Corregir Sauna' }).click();
  const edit = sauna.getByRole('form', { name: 'Corregir Sauna' });
  await edit.getByLabel('Cierra (opcional)').fill('21:30');
  await edit.getByRole('button', { name: 'Guardar los cambios' }).click();
  await expect(sauna).toContainText('de 10:00 a 21:30');

  await sauna.getByRole('button', { name: 'Dar de baja Sauna' }).click();
  await sauna.getByRole('button', { name: 'Sí, dar de baja Sauna' }).click();
  await expect(page.getByRole('status')).toContainText('Sauna quedó dado de baja');
  sauna = page.getByRole('region', { name: 'Dados de baja' }).getByRole('article', { name: 'Sector Sauna' });
  await expect(sauna).toContainText('Dado de baja');
  await shot(page, '03-sectores-del-barrio');
  await sauna.getByRole('button', { name: 'Reactivar Sauna' }).click();
  await expect(page.getByRole('status')).toContainText('Sauna volvió a estar en servicio');
  await expect(page.getByRole('region', { name: 'Dados de baja' })).toHaveCount(0);
});
