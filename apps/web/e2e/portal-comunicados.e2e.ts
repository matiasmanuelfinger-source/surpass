import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { goTo } from './menu';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la entrega 6, comunicados: la administración publica un aviso y programa otro, la
 * vecina lo ve anunciado en su portal y lo lee, la administración ve quién lo leyó y quién no, y
 * retira un comunicado que deja de verse.
 *
 * El barrio, el padrón y las cuentas se preparan por la API. Todo lo de los comunicados se hace
 * en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const ADMIN = { name: 'Alma Administradora', email: 'alma.avisos@example.com' };
const GUARD = { name: 'Gino Guardia', email: 'gino.avisos@example.com' };
const ANA = { name: 'Ana Gómez', email: 'ana.avisos@example.com' };
const BETO = { name: 'Beto Gómez', email: 'beto.avisos@example.com' };
const CARLA = { name: 'Carla Ruiz', email: 'carla.avisos@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 844 };

const WATER = {
  title: 'Corte de agua el jueves',
  body: 'El jueves de 9 a 12 no va a haber agua en el sector norte por el arreglo de la bomba.\nJunten agua la noche anterior.',
};
const MEETING = { title: 'Asamblea anual de vecinos', body: 'Se hace en el club house. Traigan el DNI para firmar el acta.' };

let communityId = '';
let admin: { context: BrowserContext; page: Page };
let ana: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
}

async function session(browser: Browser, email: string, viewport?: { width: number; height: number }) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
    ...(viewport ? { viewport } : {}),
  });
  const page = await context.newPage();
  await login(page, email);
  await expect(page.getByRole('link', { name: 'SurPass' })).toBeVisible();
  return { context, page };
}

const list = (page: Page) => page.getByRole('list', { name: 'Comunicados', exact: true });
const item = (page: Page, title: string) => list(page).getByRole('listitem').filter({ hasText: title });
const newForm = (page: Page) => page.getByRole('form', { name: 'Nuevo comunicado' });

async function seed(api: APIRequestContext) {
  const auth = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers: auth })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };

  communityId = (await post('/communities', { name: 'Barrio de los Avisos' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono',
      '12;Ana Gómez;30.123.456;propietario;11 5555-1212',
      '12;Beto Gómez;31222333;conviviente;11 5555-3434',
      '15;Carla Ruiz;28999888;propietario;11 5555-1515',
    ].join('\n'),
  });
  for (const [who, role] of [
    [ADMIN, 'community_admin'],
    [GUARD, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  for (const resident of [ANA, BETO, CARLA]) {
    const person = (await get(`${base}/persons?search=${encodeURIComponent(resident.name)}`))[0];
    const access = await post(`${base}/members/residents`, { personId: person.id, email: resident.email });
    await activate(base, access.userId);
  }
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  admin = await session(browser, ADMIN.email);
  ana = await session(browser, ANA.email, PHONE);
});

test.afterAll(async () => {
  for (const who of [admin, ana]) await who.context.close();
});

test('sin comunicados, la vecina no tiene avisos y la administración empieza de cero', async () => {
  await expect(ana.page.getByText(/sin leer/)).toHaveCount(0);
  await goTo(ana.page, 'Comunicados');
  await expect(ana.page.getByText('Todavía no hay comunicados')).toBeVisible();

  const { page } = admin;
  await page.getByRole('link', { name: 'Comunicados', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Comunicados', level: 1 })).toBeVisible();
  await expect(page.getByText('Todavía no hay comunicados')).toBeVisible();
});

test('la administración publica un comunicado y lo ve con la cuenta de lecturas en cero', async () => {
  const { page } = admin;
  await newForm(page).getByLabel('Título').fill(WATER.title);
  await newForm(page).getByLabel('Texto').fill(WATER.body);
  await newForm(page).getByLabel('Adjunto (opcional)').setInputFiles({
    name: 'Plano del corte.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'latin1'),
  });
  await expect(newForm(page).getByText('Listo: Plano del corte.pdf')).toBeVisible();
  await shot(page, '07-nuevo-comunicado');
  await newForm(page).getByRole('button', { name: 'Publicar ahora' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Comunicado publicado: los vecinos ya lo ven en el portal.' })).toBeVisible();
  await expect(newForm(page).getByLabel('Título')).toHaveValue('');
  await expect(item(page, WATER.title)).toContainText('Publicado');
  await expect(item(page, WATER.title)).toContainText('Lo publicó Alma Administradora el');
  await expect(item(page, WATER.title)).toContainText('Todavía no lo leyó nadie, de 3 vecinos con cuenta.');
  await expect(item(page, WATER.title).getByRole('link', { name: /Abrir el adjunto: Plano del corte\.pdf/ })).toBeVisible();
  await expect(newForm(page).getByText('Un PDF o una foto, hasta 2 MB.')).toBeVisible();
});

test('programa otro para más adelante: queda a la espera y los vecinos no lo ven', async () => {
  const { page } = admin;
  await newForm(page).getByLabel('Título').fill(MEETING.title);
  await newForm(page).getByLabel('Texto').fill(MEETING.body);
  await newForm(page).getByRole('radio', { name: 'Más adelante' }).check();
  const year = new Date().getFullYear() + 1;
  const when = newForm(page).getByRole('group', { name: 'Día y hora en que sale' });
  await when.getByLabel('Día').fill(`${year}-03-10`);
  await when.getByLabel('Hora').fill('19:30');
  await newForm(page).getByRole('button', { name: 'Programar comunicado' }).click();

  await expect(page.getByRole('status').filter({ hasText: `Comunicado programado: los vecinos lo ven desde el 10/03/${year} 19:30.` })).toBeVisible();
  await expect(item(page, MEETING.title)).toContainText('Programado');
  await expect(item(page, MEETING.title)).toContainText(`Sale el 10/03/${year} 19:30. Lo programó Alma Administradora.`);
  await expect(item(page, MEETING.title)).toContainText('Todavía no salió.');
  await expect(item(page, MEETING.title).getByRole('button', { name: 'Ver quién lo leyó' })).toHaveCount(0);
});

test('la vecina ve el aviso en su inicio, abre el comunicado y queda leído', async () => {
  const { page } = ana;
  await page.goto(`/b/${communityId}`);
  await expect(page.getByRole('heading', { name: 'Hola, Ana', level: 1 })).toBeVisible();
  const card = page.getByRole('link', { name: /Comunicados sin leer/ });
  await expect(card).toContainText('«Corte de agua el jueves»');
  await shot(page, '08-aviso-en-el-portal');
  await card.click();

  await expect(page.getByRole('heading', { name: 'Comunicados', level: 1 })).toBeVisible();
  await expect(page.getByText('Tenés 1 sin leer.')).toBeVisible();
  // El programado todavía no salió: no aparece.
  await expect(list(page).getByRole('listitem')).toHaveCount(1);
  const water = item(page, WATER.title);
  await expect(water).toContainText('Sin leer');
  await expect(water.getByText('Junten agua la noche anterior.')).toBeHidden();

  await water.getByText(WATER.title).click();
  await expect(water.getByText('Junten agua la noche anterior.')).toBeVisible();
  const attached = water.getByRole('link', { name: /Abrir el adjunto: Plano del corte\.pdf/ });
  await expect(attached).toBeVisible();
  const file = await page.request.get((await attached.getAttribute('href'))!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('application/pdf');
  expect((await file.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await expect(water).not.toContainText('Sin leer');
  await expect(page.getByText('Tenés 1 sin leer.')).toHaveCount(0);
  await shot(page, '09-comunicado-leido');

  await goTo(page, 'Inicio');
  await expect(page.getByRole('heading', { name: 'Hola, Ana', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: /Comunicados sin leer/ })).toHaveCount(0);
});

test('la administración ve quién lo leyó y quién todavía no, con su UF', async () => {
  const { page } = admin;
  // La cuenta se pone al día sola.
  await expect(item(page, WATER.title)).toContainText('Lo leyó 1 de 3 vecinos con cuenta.', { timeout: 30_000 });
  await item(page, WATER.title).getByRole('button', { name: 'Ver quién lo leyó' }).click();

  const read = item(page, WATER.title).locator('.lecturas > div').first();
  const pending = item(page, WATER.title).locator('.lecturas > div').last();
  await expect(read.getByRole('heading')).toHaveText('Lo leyeron (1)');
  await expect(read.getByRole('listitem')).toHaveText([/Ana Gómez.*UF 12/]);
  await expect(pending.getByRole('heading')).toHaveText('Todavía no (2)');
  await expect(pending.getByRole('listitem')).toHaveText([/Beto Gómez.*UF 12/, /Carla Ruiz.*UF 15/]);
  await shot(page, '10-quien-lo-leyo');

  await item(page, WATER.title).getByRole('button', { name: 'Ocultar quién lo leyó' }).click();
  await expect(item(page, WATER.title).locator('.lecturas')).toHaveCount(0);
});

test('un comunicado retirado deja de verse en el portal y queda marcado en la administración', async ({ browser }) => {
  const { page } = admin;
  await item(page, WATER.title).getByRole('button', { name: 'Retirar' }).click();
  await item(page, WATER.title).getByRole('button', { name: 'Sí, retirarlo' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Se retiró «Corte de agua el jueves». Los vecinos ya no lo ven.' })).toBeVisible();
  await expect(item(page, WATER.title)).toContainText('Retirado');
  await expect(item(page, WATER.title)).toContainText('Lo retiró Alma Administradora el');
  await expect(item(page, WATER.title).getByRole('button', { name: 'Retirar' })).toHaveCount(0);

  // Beto no lo había leído: ya no tiene aviso ni lo encuentra en la lista.
  const beto = await session(browser, BETO.email, PHONE);
  await expect(beto.page.getByText(/sin leer/)).toHaveCount(0);
  await goTo(beto.page, 'Comunicados');
  await expect(beto.page.getByText('Todavía no hay comunicados')).toBeVisible();
  await beto.context.close();
});

test('el comunicado programado se cancela antes de que salga', async () => {
  const { page } = admin;
  await item(page, MEETING.title).getByRole('button', { name: 'Cancelar el envío' }).click();
  await item(page, MEETING.title).getByRole('button', { name: 'Sí, que no salga' }).click();
  await expect(item(page, MEETING.title)).toContainText('Retirado');
  await shot(page, '11-comunicados-de-la-administracion');
});

test('la guardia no tiene comunicados', async ({ browser }) => {
  const guard = await session(browser, GUARD.email);
  await expect(guard.page.getByRole('link', { name: 'Comunicados' })).toHaveCount(0);
  await guard.page.goto(`/b/${communityId}/comunicados`);
  await expect(guard.page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible();
  await guard.context.close();
});

test('en un teléfono los comunicados de la administración entran en el ancho', async () => {
  const { page } = admin;
  await page.setViewportSize(PHONE);
  await page.goto(`/b/${communityId}/comunicados`);
  await expect(list(page).getByRole('listitem')).toHaveCount(2);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'desborde horizontal en comunicados').toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
});
