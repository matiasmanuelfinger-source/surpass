import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Botón de emergencias: una vecina avisa desde el portal, el puesto lo ve en rojo arriba de todo,
 * el guardia la toma ("voy en camino") y la cierra contando qué pasó. La vecina ve cada paso sin
 * recargar, y la jefa de seguridad lee el historial.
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
const JULIA = { name: 'Julia Jefa', email: 'julia.emergencias@example.com' };
const OMAR = { name: 'Omar Guardia', email: 'omar.emergencias@example.com' };
const RITA = { name: 'Rita Propietaria', email: 'rita.emergencias@example.com' };

type Session = { context: BrowserContext; page: Page };
let julia: Session;
let omar: Session;
let rita: Session;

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
const alertOf = (page: Page, title: string) => page.getByRole('alert').filter({ hasText: title });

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
  const communityId = (await post('/communities', { name: 'Las Lomas del Aviso' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Sur' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;telefono', '31;Rita Propietaria;27111222;propietario;11 5555-3131'].join('\n'),
  });
  for (const [who, role] of [
    [JULIA, 'security_chief'],
    [OMAR, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const persons = await (await api.get(`${base}/persons?search=27111222`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: RITA.email });
  await activate(base, access.userId);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  omar = await session(browser, OMAR.email);
  await expect(omar.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await omar.page.getByRole('button', { name: 'Tomar Garita Sur' }).click();
  await expect(omar.page.getByRole('heading', { name: 'Garita Sur', level: 1 })).toBeVisible();
  rita = await session(browser, RITA.email);
  await expect(rita.page.getByRole('heading', { name: 'Invitaciones', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  for (const s of [julia, omar, rita]) await s?.context.close();
});

test('la vecina avisa una emergencia médica desde el portal, con una indicación para la guardia', async () => {
  const { page } = rita;
  await nav(page).getByRole('link', { name: 'Emergencia', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Emergencia', level: 1 })).toBeVisible();
  await expect(page.getByText('al 107 (emergencias médicas)', { exact: false })).toBeVisible();
  await shot(page, 'emergencias-01-portal');

  await page.getByRole('button', { name: 'Emergencia médica' }).click();
  await expect(page.getByText('Vas a avisar a la guardia: Emergencia médica en la UF 31.')).toBeVisible();
  await page
    .getByLabel('Algo que tenga que saber la guardia (opcional)')
    .fill('Mi papá se descompuso, entren por atrás');
  await page.getByRole('button', { name: 'Avisar a la guardia' }).click();

  const status = page.getByRole('status', { name: 'Tu aviso a la guardia' });
  await expect(status).toContainText('Emergencia médica en la UF 31');
  await expect(status).toContainText('La guardia ya ve tu aviso');
  await expect(page.getByRole('button', { name: 'Emergencia médica' })).toHaveCount(0);
});

test('el puesto la ve en rojo arriba de todo, sin recargar, y el guardia va en camino', async () => {
  const { page } = omar;
  const alert = alertOf(page, 'Emergencia médica en la UF 31');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Avisó Rita Propietaria');
  await expect(alert.getByRole('link', { name: '11 5555-3131' })).toHaveAttribute('href', 'tel:1155553131');
  await expect(alert).toContainText('Mi papá se descompuso, entren por atrás');
  await shot(page, 'emergencias-02-puesto-en-rojo');

  await alert.getByRole('button', { name: 'Voy en camino' }).click();
  await expect(alert).toContainText('La está atendiendo Omar Guardia');
});

test('la vecina ve quién va en camino sin recargar', async () => {
  await expect(rita.page.getByRole('status', { name: 'Tu aviso a la guardia' })).toContainText(
    'Omar Guardia, de la guardia, va en camino',
  );
  await shot(rita.page, 'emergencias-03-va-en-camino');
});

test('el guardia la cierra contando qué pasó, y deja de figurar en el puesto', async () => {
  const { page } = omar;
  const alert = alertOf(page, 'Emergencia médica en la UF 31');
  await alert.getByRole('button', { name: 'Terminó: cerrar la emergencia' }).click();
  await alert.getByRole('radio', { name: 'Atendida' }).check();
  await alert.getByLabel('Qué pasó').fill('Llegó la ambulancia y lo trasladó al sanatorio');
  await alert.getByRole('button', { name: 'Cerrar la emergencia' }).click();
  await expect(alert).toHaveCount(0);

  const previous = rita.page.getByRole('list', { name: 'Avisos anteriores' });
  await expect(previous).toContainText('Atendida: Llegó la ambulancia y lo trasladó al sanatorio');
  await expect(rita.page.getByRole('button', { name: 'Emergencia médica' })).toBeVisible();
});

test('si la avisó sin querer, la vecina la cancela y el puesto deja de verla', async () => {
  const { page } = rita;
  await page.getByRole('button', { name: 'Robo o intrusión' }).click();
  await page.getByRole('button', { name: 'Avisar a la guardia' }).click();
  await expect(alertOf(omar.page, 'Robo o intrusión en la UF 31')).toBeVisible();

  await page.getByRole('button', { name: 'Fue sin querer: cancelar el aviso' }).click();
  await page.getByRole('button', { name: 'Sí, cancelar el aviso' }).click();
  await expect(page.getByRole('list', { name: 'Avisos anteriores' })).toContainText('Cancelada por quien avisó');
  await expect(alertOf(omar.page, 'Robo o intrusión en la UF 31')).toHaveCount(0);
});

test('la jefa de seguridad lee el historial; el guardia y la vecina no lo ven', async ({ browser }) => {
  await expect(nav(omar.page).getByRole('link', { name: 'Emergencias' })).toHaveCount(0);
  await expect(nav(rita.page).getByRole('link', { name: 'Emergencias' })).toHaveCount(0);

  julia = await session(browser, JULIA.email);
  await nav(julia.page).getByRole('link', { name: 'Emergencias' }).click();
  const table = julia.page.getByRole('table', { name: 'Historial de emergencias' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table.getByRole('row', { name: /Robo o intrusión/ })).toContainText('Cancelada por quien avisó');
  const medical = table.getByRole('row', { name: /Emergencia médica/ });
  await expect(medical).toContainText('Omar Guardia');
  await expect(medical).toContainText('Atendida');
  await expect(medical).toContainText('Llegó la ambulancia');
  await shot(julia.page, 'emergencias-04-historial');
});
