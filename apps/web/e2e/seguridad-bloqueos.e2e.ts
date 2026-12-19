import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Lista de bloqueo: el jefe de seguridad carga a quién no se deja entrar, el guardia lo ve en rojo
 * al buscarlo y SurPass no le deja registrar el ingreso. Al levantarlo, vuelve a entrar normal.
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
const JULIA = { name: 'Julia Jefa', email: 'julia.bloqueos@example.com' };
const OMAR = { name: 'Omar Guardia', email: 'omar.bloqueos@example.com' };

let julia: { context: BrowserContext; page: Page };
let omar: { context: BrowserContext; page: Page };

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
  });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};
const blockCard = (page: Page, name: string) =>
  page.getByRole('article', { name: `${name} tiene prohibido el ingreso` });

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const communityId = (await post('/communities', { name: 'Los Aromos del Bloqueo' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Norte' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo;telefono', '21;Rita Propietaria;26111222;propietario;11 5555-2121'].join('\n'),
  });
  for (const [who, role] of [
    [JULIA, 'security_chief'],
    [OMAR, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, {
      email: who.email,
      fullName: who.name,
      role,
    });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  julia = await session(browser, JULIA.email);
  await expect(nav(julia.page).getByRole('link', { name: 'Bloqueos' })).toBeVisible();
  omar = await session(browser, OMAR.email);
  await expect(omar.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await omar.page.getByRole('button', { name: 'Tomar Garita Norte' }).click();
  await expect(omar.page.getByRole('heading', { name: 'Garita Norte', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await julia?.context.close();
  await omar?.context.close();
});

test('el guardia no administra la lista de bloqueo', async () => {
  await expect(nav(omar.page).getByRole('link', { name: 'Bloqueos' })).toHaveCount(0);
});

test('con el nombre solo no se puede bloquear a nadie', async () => {
  const { page } = julia;
  await nav(page).getByRole('link', { name: 'Bloqueos' }).click();
  await expect(page.getByRole('heading', { name: 'Bloqueos', level: 1 })).toBeVisible();
  await expect(page.getByText('No hay nadie bloqueado')).toBeVisible();
  await page.getByLabel('Nombre y apellido').fill('Sin Datos');
  await page.getByLabel('Motivo').fill('Prueba');
  await page.getByRole('button', { name: 'Bloquear el ingreso' }).click();
  await expect(page.locator('p[role=alert]')).toContainText('Indicá el documento, la patente o la persona del padrón');
});

test('la jefa de seguridad bloquea a una persona por documento y a un auto por patente', async () => {
  const { page } = julia;
  await page.getByLabel('Nombre y apellido').fill('Carlos Moroso');
  await page.getByLabel('Documento').fill('30.555.666');
  await page.getByLabel('Motivo').fill('Amenazó al personal de la guardia el 10/12');
  await page.getByRole('button', { name: 'Bloquear el ingreso' }).click();
  await expect(page.getByRole('status')).toContainText('Carlos Moroso quedó bloqueado');

  await page.getByLabel('Nombre y apellido').fill('Fletes Rápidos');
  await page.getByLabel('Patente').fill('AB123CD');
  await page.getByLabel('Motivo').fill('Dañó la barrera y no se hizo cargo');
  await page.getByRole('button', { name: 'Bloquear el ingreso' }).click();
  await expect(page.getByRole('status')).toContainText('Fletes Rápidos quedó bloqueado');

  const active = page.getByRole('list', { name: 'Bloqueos vigentes' });
  await expect(active.getByRole('listitem')).toHaveCount(2);
  await expect(active.getByRole('listitem', { name: 'Bloqueo de Carlos Moroso' })).toContainText('DNI 30.555.666');
  await expect(active.getByRole('listitem', { name: 'Bloqueo de Fletes Rápidos' })).toContainText('patente AB123CD');
  await shot(page, 'bloqueos-01-lista');
});

test('el guardia lo ve en rojo al buscarlo y SurPass no le deja registrar el ingreso', async () => {
  const { page } = omar;
  await search(page, '30555666');
  const card = blockCard(page, 'Carlos Moroso');
  await expect(card).toContainText('No puede entrar');
  await expect(card).toContainText('Amenazó al personal de la guardia el 10/12');
  await expect(page.getByText('No hay nadie en el padrón ni adentro que coincida')).toHaveCount(0);
  await shot(page, 'bloqueos-02-puesto-en-rojo');

  // Aunque la cargue como visita sin aviso, la API frena el ingreso.
  await page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();
  await page.getByLabel('Nombre y apellido').fill('Carlos Moroso');
  await page.getByLabel('Documento').fill('30555666');
  await page.getByLabel('UF a la que va').fill('21');
  await page.getByRole('button', { name: 'UF 21', exact: true }).click();
  await page.getByRole('radio', { name: /Rita Propietaria/ }).check();
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.locator('p[role=alert]')).toContainText('Esta persona tiene prohibido el ingreso al barrio');
  await expect(page.getByText('No hay visitas adentro.')).toBeVisible();
});

test('el auto bloqueado aparece al buscar su patente', async () => {
  const { page } = omar;
  await page.goto(page.url());
  await search(page, 'AB123');
  await expect(blockCard(page, 'Fletes Rápidos')).toContainText('Dañó la barrera');
});

test('al levantar el bloqueo, con motivo, la persona vuelve a entrar normal', async () => {
  const { page } = julia;
  const item = page.getByRole('listitem', { name: 'Bloqueo de Carlos Moroso' });
  await item.getByRole('button', { name: 'Levantar el bloqueo' }).click();
  await item.getByLabel('Por qué se levanta').fill('Pidió disculpas por escrito y lo aprobó el consejo');
  await item.getByRole('button', { name: 'Levantar el bloqueo de Carlos Moroso' }).click();
  await expect(page.getByRole('status')).toContainText('Se levantó el bloqueo de Carlos Moroso');

  await expect(page.getByRole('list', { name: 'Bloqueos vigentes' }).getByRole('listitem')).toHaveCount(1);
  const past = page.getByRole('list', {
    name: 'Bloqueos levantados y vencidos',
  });
  const lifted = past.getByRole('listitem', {
    name: 'Bloqueo de Carlos Moroso',
  });
  await expect(lifted).toContainText('Levantado');
  await expect(lifted).toContainText('Pidió disculpas por escrito');
  await expect(lifted).toContainText('Lo levantó Julia Jefa');
  await shot(page, 'bloqueos-03-levantado');

  await omar.page.goto(omar.page.url());
  await search(omar.page, '30555666');
  await expect(omar.page.getByText('No hay nadie en el padrón ni adentro que coincida')).toBeVisible();
  await expect(blockCard(omar.page, 'Carlos Moroso')).toHaveCount(0);
});
