import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Invitaciones del barrio: la jefa de seguridad ve las invitaciones de todas las UF, busca una, le
 * pone una hora propia de toque de queda y anula otra con motivo. El vecino ve quién la anuló y por
 * qué.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const CHIEF = { email: 'juana.invitaciones@example.com', name: 'Juana Jefa' };
const OWNER = { email: 'mora.invitaciones@example.com', name: 'Mora Anfitriona' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

let chief: { context: BrowserContext; page: Page };
let owner: { context: BrowserContext; page: Page };
let communityId = '';

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown, as = headers) => {
    const res = await api.post(path, { data, headers: as });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  communityId = (await post('/communities', { name: 'Los Robles de las Visitas' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: ['uf;nombre;documento;vinculo', '22;Mora Anfitriona;32555111;propietario', '23;Nico Vecino;32555222;propietario'].join(
      '\n',
    ),
  });
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  const lot = (code: string) => lots.find((l) => l.code === code)!.id;
  const resident = async (document: string, email: string) => {
    const persons = await get(`${base}/persons?search=${document}`);
    const access = await post(`${base}/members/residents`, { personId: persons[0].id, email });
    const link = await post(`${base}/members/${access.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
    return { Authorization: `Bearer ${await apiToken(api, { email, password: PASSWORD })}` };
  };
  const mora = await resident('32555111', OWNER.email);
  const nico = await resident('32555222', 'nico.invitaciones@example.com');
  await post(`${base}/lots/${lot('22')}/authorizations`, { kind: 'single', guestName: 'Rocío Amiga', guestDocument: '40111222', date: today() }, mora);
  await post(`${base}/lots/${lot('22')}/authorizations`, { kind: 'single', guestName: 'Lucas Primo', date: today() }, mora);
  await post(`${base}/lots/${lot('23')}/authorizations`, { kind: 'single', guestName: 'Pablo Plomero', category: 'service', date: today() }, nico);

  const member = await post(`${base}/members`, { email: CHIEF.email, fullName: CHIEF.name, role: 'security_chief' });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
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

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  chief = await session(browser, CHIEF.email);
  owner = await session(browser, OWNER.email);
});

test.afterAll(async () => {
  await chief?.context.close();
  await owner?.context.close();
});

test('la jefa de seguridad ve las invitaciones de todas las UF y busca una', async () => {
  const { page } = chief;
  await nav(page).getByRole('link', { name: 'Invitaciones del barrio' }).click();
  await expect(page.getByRole('heading', { name: 'Invitaciones del barrio', level: 1 })).toBeVisible();
  const rocio = page.getByRole('row', { name: 'Invitación de Rocío Amiga, UF 22' });
  await expect(rocio).toContainText('DNI 40.111.222');
  await expect(rocio).toContainText('Invitó Mora Anfitriona');
  await expect(rocio).toContainText('Vigente');
  await expect(page.getByRole('row', { name: 'Invitación de Pablo Plomero, UF 23' })).toContainText('Servicio');
  await expect(page.getByText('3 invitaciones')).toBeVisible();

  const search = page.getByRole('form', { name: 'Buscar invitaciones' });
  await search.getByLabel('Nombre, documento o UF').fill('lucas');
  await search.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('1 invitación')).toBeVisible();
  await expect(page.getByRole('row', { name: 'Invitación de Lucas Primo, UF 22' })).toBeVisible();
  await search.getByLabel('Nombre, documento o UF').fill('');
  await search.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('3 invitaciones')).toBeVisible();
});

test('le pone toque de queda propio a una y anula otra con motivo', async () => {
  const { page } = chief;
  const rocio = page.getByRole('row', { name: 'Invitación de Rocío Amiga, UF 22' });
  await rocio.getByText('Acciones').click();
  await rocio.getByRole('button', { name: 'Toque de queda propio' }).click();
  const curfew = rocio.getByRole('form', { name: 'Toque de queda de Rocío Amiga' });
  await curfew.getByLabel('Desde las (HH:MM)').fill('01:30');
  await curfew.getByRole('button', { name: 'Guardar la hora' }).click();
  await expect(page.getByRole('status')).toHaveText('Rocío Amiga tiene toque de queda propio desde las 01:30.');
  await expect(rocio).toContainText('Toque de queda propio: desde las 01:30');

  const lucas = page.getByRole('row', { name: 'Invitación de Lucas Primo, UF 22' });
  await lucas.getByText('Acciones').click();
  await lucas.getByRole('button', { name: 'Anular' }).click();
  const form = lucas.getByRole('form', { name: 'Anular la invitación de Lucas Primo' });
  await form.getByLabel('Por qué la anulás').fill('Tiene prohibida la entrada por el reglamento');
  await shot(page, '01-invitaciones-del-barrio');
  await form.getByRole('button', { name: 'Anular la invitación' }).click();
  await expect(page.getByRole('status')).toHaveText('Anulaste la invitación de Lucas Primo: su QR y su enlace ya no sirven.');
  // Ya no figura entre las vigentes; con todas, figura anulada con el motivo.
  await expect(lucas).toHaveCount(0);
  await page.getByLabel('Ver también las anuladas y vencidas').check();
  await page.getByRole('form', { name: 'Buscar invitaciones' }).getByRole('button', { name: 'Buscar' }).click();
  await expect(lucas).toContainText('Anulada');
  await expect(lucas).toContainText('La anuló Juana Jefa: Tiene prohibida la entrada por el reglamento');
  await expect(lucas.getByText('Acciones')).toHaveCount(0);
});

test('la vecina ve que la administración anuló su invitación y por qué', async () => {
  const { page } = owner;
  await nav(page).getByRole('link', { name: 'Invitaciones' }).click();
  const item = page.getByText('La anuló la administración: Tiene prohibida la entrada por el reglamento');
  await expect(item).toBeVisible();
});

test('la guardia y los vecinos no ven la pantalla', async () => {
  const res = await owner.page.request.get(`/api/backend/communities/${communityId}/authorizations`);
  expect(res.status()).toBe(403);
  await expect(nav(owner.page).getByRole('link', { name: 'Invitaciones del barrio' })).toHaveCount(0);
});
