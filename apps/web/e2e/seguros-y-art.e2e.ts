import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { portrait } from './pictures';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Seguros y ART con su archivo: la administración carga el PDF o la foto de la póliza de un obrero
 * y de un proveedor del padrón, con su vencimiento. Quedan todos, vencidos y vigentes; un seguro
 * que vence después renueva el del obrero, y la guardia ve al buscar si el seguro está vencido.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const NORA = { email: 'nora.seguros@example.com', name: 'Nora Administradora' };
const LUIS = { email: 'luis.seguros@example.com', name: 'Luis Garita' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const dayInAr = (offsetDays: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );
const shown = (iso: string) => iso.split('-').reverse().join('/');

const POLICY_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
);

let communityId: string;
let uf61: string;
let nora: { context: BrowserContext; page: Page };
let luis: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  communityId = (await post('/communities', { name: 'Las Acacias de los Seguros' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Este' });
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo;telefono',
      '61;Rita Acacia;28666111;propietario;11 5555-6161',
      '61;Julio Jardinero;29666222;proveedor;',
    ].join('\n'),
  });
  for (const [who, role] of [
    [NORA, 'community_admin'],
    [LUIS, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  uf61 = lots.find((l) => l.code === '61')!.id;
  const work = await post(`${base}/works`, {
    lotId: uf61,
    description: 'Ampliación del quincho',
    contractor: 'Construcciones Acacia',
    managerName: 'Beto Capataz',
    managerPhone: '11 5555-6262',
    validFrom: dayInAr(0),
    validUntil: dayInAr(60),
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    timeFrom: '00:00',
    timeUntil: '23:59',
  });
  await post(`${base}/works/${work.id}/workers`, {
    fullName: 'Hernán Albañil',
    documentNumber: '30666333',
    insuranceUntil: dayInAr(10),
  });
  await post(`${base}/works/${work.id}/workers`, {
    fullName: 'Ramiro Pintor',
    documentNumber: '31666444',
    insuranceUntil: dayInAr(7),
  });
}

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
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

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  nora = await session(browser, NORA.email);
  luis = await session(browser, LUIS.email);
});

test.afterAll(async () => {
  await nora?.context.close();
  await luis?.context.close();
});

test('la administración sube el PDF de la ART de un obrero y eso le renueva el seguro', async () => {
  const { page } = nora;
  await nav(page).getByRole('link', { name: 'Obras' }).click();
  const staff = page.getByRole('table', { name: 'Personal de la obra de la UF 61' });
  const row = staff.getByRole('row').filter({ hasText: '30.666.333' });
  await expect(row).toContainText(shown(dayInAr(10)));
  await row.getByRole('button', { name: 'Seguros y ART de Hernán Albañil' }).click();
  const files = page.getByRole('region', { name: 'Seguros y ART de Hernán Albañil' });
  await expect(files).toContainText('Todavía no tiene ningún seguro cargado.');

  const form = files.getByRole('form', { name: 'Cargar un seguro de Hernán Albañil' });
  await form.getByLabel('PDF o foto de la póliza').setInputFiles({
    name: 'art-hernan.pdf',
    mimeType: 'application/pdf',
    buffer: POLICY_PDF,
  });
  await expect(form).toContainText('Listo: art-hernan.pdf');
  await form.getByLabel('Aseguradora o ART').fill('Provincia ART');
  await form.getByLabel('Número de póliza').fill('PA-778899');
  await form.getByLabel('Vence el').fill(dayInAr(200));
  await form.getByRole('button', { name: 'Guardar seguro' }).click();
  await expect(form.getByRole('status')).toHaveText(`Seguro guardado: vence el ${shown(dayInAr(200))}.`);
  const listed = files.getByRole('listitem').filter({ hasText: shown(dayInAr(200)) });
  await expect(listed).toContainText('Vigente');
  await expect(listed).toContainText('Provincia ART, póliza PA-778899');
  await expect(listed).toContainText('Lo cargó Nora Administradora');
  // El seguro del obrero pasa a vencer con el nuevo.
  await expect(row).toContainText(shown(dayInAr(200)));
  await expect(row).toContainText('1 archivo');

  // El archivo se abre tal cual se subió.
  const href = await listed.getByRole('link', { name: /Ver PDF/ }).getAttribute('href');
  const file = await page.request.get(href!);
  expect(file.headers()['content-type']).toBe('application/pdf');
  expect(Buffer.compare(await file.body(), POLICY_PDF)).toBe(0);
});

test('una foto de la póliza vieja se guarda igual: quedan las dos, la vencida abajo', async () => {
  const { page } = nora;
  const files = page.getByRole('region', { name: 'Seguros y ART de Hernán Albañil' });
  const form = files.getByRole('form', { name: 'Cargar un seguro de Hernán Albañil' });
  await form.getByLabel('PDF o foto de la póliza').setInputFiles({
    name: 'foto-poliza.png',
    mimeType: 'image/png',
    buffer: portrait(),
  });
  await expect(form).toContainText('Listo: foto-poliza.jpg');
  await form.getByLabel('Aseguradora o ART').fill('Provincia ART');
  await form.getByLabel('Vence el').fill(dayInAr(-60));
  await form.getByRole('button', { name: 'Guardar seguro' }).click();
  await expect(form.getByRole('status')).toHaveText(`Seguro guardado: vence el ${shown(dayInAr(-60))}.`);
  const items = files.getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Vigente');
  await expect(items.nth(1)).toContainText('Vencido');
  await expect(items.nth(1).getByRole('link', { name: /Ver foto/ })).toBeVisible();
  // La vieja no le acorta el seguro al obrero.
  await expect(page.getByRole('row').filter({ hasText: '30.666.333' })).toContainText(shown(dayInAr(200)));
  await shot(page, '01-seguros-de-un-obrero');
});

test('un archivo que no es PDF ni foto no se carga', async () => {
  const { page } = nora;
  const form = page.getByRole('form', { name: 'Cargar un seguro de Hernán Albañil' });
  await form.getByLabel('PDF o foto de la póliza').setInputFiles({
    name: 'nota.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('no es una póliza'),
  });
  await expect(form.getByRole('alert')).toHaveText('Ese archivo no se puede usar. Subí un PDF o una foto.');
});

test('al proveedor de una UF se le carga su seguro desde el padrón', async () => {
  const { page } = nora;
  await page.goto(`/b/${communityId}/padron/lotes/${uf61}`);
  await page
    .getByRole('row', { name: /Julio Jardinero/ })
    .getByRole('button', { name: 'Corregir datos' })
    .click();
  const files = page.getByRole('region', { name: 'Seguros y ART de Julio Jardinero' });
  await expect(files).toContainText('Todavía no tiene ningún seguro cargado.');
  const form = files.getByRole('form', { name: 'Cargar un seguro de Julio Jardinero' });
  await form.getByLabel('PDF o foto de la póliza').setInputFiles({
    name: 'seguro-julio.pdf',
    mimeType: 'application/pdf',
    buffer: POLICY_PDF,
  });
  await form.getByLabel('Aseguradora o ART').fill('La Segunda');
  await form.getByLabel('Vence el').fill(dayInAr(-3));
  await form.getByRole('button', { name: 'Guardar seguro' }).click();
  await expect(files.getByRole('listitem')).toContainText('Vencido');
  await shot(page, '02-seguro-de-un-proveedor');

  // A la propietaria no se le ofrece: no trabaja en la UF.
  await page
    .getByRole('row', { name: /Rita Acacia/ })
    .getByRole('button', { name: 'Corregir datos' })
    .click();
  await expect(page.getByRole('region', { name: 'Seguros y ART de Rita Acacia' })).toHaveCount(0);
});

test('la guardia ve al buscarlo que el seguro del proveedor está vencido', async () => {
  const { page } = luis;
  await expect(page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Tomar Garita Este' }).click();
  await expect(page.getByRole('heading', { name: 'Garita Este', level: 1 })).toBeVisible();
  await page.getByLabel('Quién entra o sale').fill('julio');
  await page.getByLabel('Quién entra o sale').press('Enter');
  const card = page.getByRole('article').filter({ hasText: 'Julio Jardinero' });
  await expect(card).toContainText(`Seguro o ART vencido el ${shown(dayInAr(-3))}`);
  await shot(page, '03-seguro-vencido-en-el-puesto');
});

test('el inicio de la administración avisa los seguros vencidos y los que están por vencer', async () => {
  const { page } = nora;
  await nav(page).getByRole('link', { name: 'Inicio' }).click();
  const card = page.getByRole('link', { name: /Seguros por vencer/ });
  await expect(card).toContainText('2');
  await expect(card).toContainText('1 vencido y 1 por vencer en 15 días.');

  const list = page.getByRole('region', { name: 'Seguros por vencer (2)' });
  const items = list.getByRole('listitem');
  // Primero el vencido. Hernán ya no figura: su seguro nuevo vence en 200 días.
  await expect(items.nth(0)).toContainText('Julio Jardinero');
  await expect(items.nth(0)).toContainText('Proveedor · UF 61');
  await expect(items.nth(0)).toContainText('Venció hace 3 días');
  await expect(items.nth(1)).toContainText('Ramiro Pintor');
  await expect(items.nth(1)).toContainText('Obra: Ampliación del quincho · UF 61');
  await expect(items.nth(1)).toContainText('Vence en 7 días');
  await expect(list).not.toContainText('Hernán Albañil');
  await shot(page, '04-inicio-con-seguros-por-vencer');

  await list.getByRole('link', { name: 'Cargar el seguro nuevo de Julio Jardinero' }).click();
  await expect(page).toHaveURL(new RegExp(`/padron/lotes/${uf61}$`));
});

test('la guardia no recibe ese aviso', async () => {
  const res = await luis.page.request.get(`/api/backend/communities/${communityId}/insurance/expiring`);
  expect(res.status()).toBe(403);
});

test('si el barrio pide seguro al día, la guardia ve que el proveedor vencido no puede entrar', async () => {
  const { page } = nora;
  await page.goto(`/b/${communityId}/reglas`);
  const rule = page.getByLabel('Empleados y proveedores del padrón sin seguro o ART al día no entran');
  await expect(rule).not.toBeChecked();
  await rule.check();
  await page.getByRole('button', { name: 'Guardar reglas' }).click();
  await expect(page.getByRole('status')).toContainText('Reglas guardadas.');
  await page.reload();
  await expect(rule).toBeChecked();

  const guard = luis.page;
  await guard.getByLabel('Quién entra o sale').fill('julio');
  await guard.getByLabel('Quién entra o sale').press('Enter');
  const card = guard.getByRole('article').filter({ hasText: 'Julio Jardinero' });
  await expect(card).toContainText(`Seguro o ART vencido el ${shown(dayInAr(-3))}: el barrio no lo deja entrar`);
  await shot(guard, '06-seguro-vencido-no-entra');
  // Y la API no lo deja entrar aunque se intente igual.
  const julio = (await (
    await guard.request.get(`/api/backend/communities/${communityId}/persons?search=29666222`)
  ).json()) as { id: string }[];
  const tried = await guard.request.post(`/api/backend/communities/${communityId}/movements/entries`, {
    data: { personId: julio[0]?.id, lotId: uf61 },
    headers: { Origin: new URL(guard.url()).origin },
  });
  expect(tried.status()).toBe(409);
  expect(await tried.json()).toMatchObject({ code: 'insurance_required' });
});

test('un seguro cargado por error se retira con motivo: queda a la vista y el obrero vuelve al que queda', async () => {
  const { page } = nora;
  await nav(page).getByRole('link', { name: 'Obras' }).click();
  const row = page.getByRole('table', { name: 'Personal de la obra de la UF 61' }).getByRole('row').filter({ hasText: '30.666.333' });
  await row.getByRole('button', { name: 'Seguros y ART de Hernán Albañil' }).click();
  const files = page.getByRole('region', { name: 'Seguros y ART de Hernán Albañil' });
  const wrong = files.getByRole('listitem').filter({ hasText: shown(dayInAr(200)) });
  await wrong.getByRole('button', { name: 'Retirar' }).click();
  const form = files.getByRole('form', { name: `Retirar el seguro que vence el ${shown(dayInAr(200))}` });
  await form.getByLabel('Por qué lo retirás').fill('Era la póliza de otra obra');
  await form.getByRole('button', { name: 'Retirar el archivo' }).click();
  await expect(files.getByRole('status')).toHaveText(`Retiraste el seguro que vencía el ${shown(dayInAr(200))}: ya no cuenta.`);
  await expect(wrong).toContainText('Retirado');
  await expect(wrong).toContainText('Lo retiró Nora Administradora');
  await expect(wrong).toContainText('Era la póliza de otra obra');
  await expect(wrong.getByRole('button', { name: 'Retirar' })).toHaveCount(0);
  // El seguro del obrero vuelve al único que queda, que está vencido.
  await expect(row).toContainText(shown(dayInAr(-60)));
  await shot(page, '05-seguro-retirado');
});
