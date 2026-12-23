import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { barrier } from './pictures';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Infracciones: el guardia labra un acta contra una UF por ruidos molestos. La propietaria la ve
 * en su portal y manda su descargo. La administradora lee el descargo y aplica una multa, que la
 * propietaria ve resuelta. Una segunda acta se anula.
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
const PIA = { email: 'pia.infracciones@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.infracciones@example.com', role: 'community_admin' };
const GUS = { name: 'Gus Guardia', email: 'gus.infracciones@example.com', role: 'guard' };
const NOISE = 'Música fuerte después de la medianoche';

let pia: { context: BrowserContext; page: Page };
let ada: { context: BrowserContext; page: Page };
let gus: { context: BrowserContext; page: Page };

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
  const communityId = (await post('/communities', { name: 'Los Robles del Reglamento' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 1' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '7;Pía Propietaria;29777111;propietario',
      '8;Otro Vecino;29777222;propietario',
    ].join('\n'),
  });
  for (const who of [ADA, GUS]) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role: who.role });
    await activate(base, member.userId);
  }
  const persons = await (await api.get(`${base}/persons?search=29777111`, { headers })).json();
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
const acta = (page: Page, uf: string) => page.getByRole('article', { name: `Ruidos molestos en la UF ${uf}` });

async function labrar(page: Page, uf: string, description: string, withPhoto = false) {
  const form = page.getByRole('form', { name: 'Labrar un acta' });
  await form.getByLabel('UF', { exact: true }).selectOption({ label: `UF ${uf}` });
  await form.getByLabel('Tipo').selectOption({ label: 'Ruidos molestos' });
  await form.getByLabel('Dónde (opcional)').fill('Frente a la UF');
  await form.getByLabel('Qué pasó').fill(description);
  if (withPhoto) {
    await form.getByLabel('Archivo de la foto').setInputFiles({ name: 'acta.png', mimeType: 'image/png', buffer: barrier() });
    await expect(form.getByAltText('Foto 1 del acta')).toBeVisible();
  }
  await form.getByRole('button', { name: 'Labrar el acta' }).click();
  await expect(form.getByRole('status')).toContainText(`Labraste el acta contra la UF ${uf} por ruidos molestos`);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  gus = await session(browser, GUS.email);
  await expect(gus.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  pia = await session(browser, PIA.email);
  await fromHome(pia.page, 'Invitaciones');
  ada = await session(browser, ADA.email);
  await fromHome(ada.page, 'Padrón');
});

test.afterAll(async () => {
  for (const who of [gus, pia, ada]) await who?.context.close();
});

test('el guardia labra un acta contra una UF', async () => {
  const { page } = gus;
  await nav(page).getByRole('link', { name: 'Infracciones' }).click();
  await expect(page.getByRole('heading', { name: 'Infracciones', level: 1 })).toBeVisible();
  // La guardia labra actas pero no ve la lista del barrio.
  await expect(page.getByRole('table')).toHaveCount(0);
  await labrar(page, '7', NOISE, true);
  await labrar(page, '8', 'Perros ladrando toda la noche');
  await shot(page, '01-labrar-acta');
});

test('la propietaria ve el acta de su UF y manda su descargo', async () => {
  const { page } = pia;
  await nav(page).getByRole('link', { name: 'Infracciones' }).click();
  const card = acta(page, '7');
  await expect(card).toContainText(NOISE);
  await expect(card).toContainText('Pendiente');
  await expect(card).toContainText('Gus Guardia');
  // La prueba que adjuntó el guardia, para poder contestar.
  await expect(card.getByAltText('Foto 1 del acta')).toBeVisible();
  // La de otra UF no le aparece.
  await expect(acta(page, '8')).toHaveCount(0);

  await card.getByLabel('Tu descargo').fill('Fue el cumpleaños de mi hija, ya bajamos la música a la una.');
  await card
    .getByLabel('Archivo de la foto')
    .setInputFiles({ name: 'descargo.png', mimeType: 'image/png', buffer: barrier() });
  await expect(card.getByAltText('Foto 1 del descargo')).toBeVisible();
  await card.getByRole('button', { name: 'Mandar el descargo' }).click();
  await expect(card.getByRole('status')).toContainText('Mandaste tu descargo');
  await expect(card).toContainText('Con descargo');
  await expect(card.getByRole('button', { name: 'Mandar el descargo' })).toHaveCount(0);
  await shot(page, '02-descargo');
});

test('la administradora lee el descargo y aplica una multa', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Infracciones' }).click();
  const rows = page.getByRole('row');
  await expect(rows.filter({ hasText: NOISE })).toContainText('Con descargo');
  await expect(rows.filter({ hasText: 'Perros ladrando' })).toContainText('Pendiente');
  await shot(page, '03-actas-pendientes');

  // El reglamento fija la multa por ruidos.
  await page.getByRole('link', { name: 'Multas del reglamento' }).click();
  const rules = page.getByRole('form', { name: 'Multas del reglamento' });
  await rules.getByLabel('Ruidos molestos ($)').fill('50.000');
  await rules.getByRole('button', { name: 'Guardar las multas' }).click();
  await expect(rules.getByRole('status')).toHaveText('Guardaste las multas del reglamento.');
  await page.reload();
  await expect(rules.getByLabel('Ruidos molestos ($)')).toHaveValue('50.000');
  await shot(page, '03b-multas-del-reglamento');
  await page.getByRole('link', { name: 'Pendientes' }).click();

  await page.getByRole('link', { name: NOISE }).click();
  await expect(page.getByRole('heading', { name: 'Acta de infracción', level: 1 })).toBeVisible();
  const card = acta(page, '7');
  const appeal = card.getByRole('region', { name: 'Descargo de la UF' });
  await expect(appeal).toContainText('cumpleaños de mi hija');
  await expect(appeal.getByAltText('Foto 1 del descargo')).toBeVisible();
  expect(await appeal.getByAltText('Foto 1 del descargo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(card.getByAltText('Foto 1 del acta')).toBeVisible();

  const form = card.getByRole('form', { name: 'Resolver el acta' });
  await expect(form.getByRole('note')).toHaveText(
    'Es la primera sanción de esta UF por este tipo de infracción en el último año. ' +
      'El reglamento sugiere una multa de $ 50.000,00.',
  );
  await form.getByRole('radio', { name: 'Multa' }).check();
  await form.getByLabel('Motivo').fill('Ruidos después de la una, según el reglamento.');
  // Con multa, el monto es obligatorio; viene el que sugiere el reglamento.
  await expect(form.getByLabel('Monto en pesos')).toHaveAttribute('required', '');
  await expect(form.getByLabel('Monto en pesos')).toHaveValue('50.000');
  await form.getByRole('button', { name: 'Guardar la resolución' }).click();
  await expect(card.getByRole('region', { name: 'Resolución' })).toContainText('Se aplicó una multa de $ 50.000,00');
  await expect(card).toContainText('Multa');
  await expect(card.getByRole('form', { name: 'Resolver el acta' })).toHaveCount(0);
  await shot(page, '04-multa');
});

test('la otra acta se anula y sale de las pendientes', async () => {
  const { page } = ada;
  await page.getByRole('link', { name: 'Volver a Infracciones' }).click();
  await page.getByRole('link', { name: 'Perros ladrando toda la noche' }).click();
  const form = page.getByRole('form', { name: 'Resolver el acta' });
  await form.getByRole('radio', { name: 'Anular el acta' }).check();
  await form.getByLabel('Motivo').fill('Los perros eran de la UF de al lado.');
  await form.getByRole('button', { name: 'Guardar la resolución' }).click();
  await expect(page.getByRole('region', { name: 'Resolución' })).toContainText('Se anuló el acta');

  await page.getByRole('link', { name: 'Volver a Infracciones' }).click();
  await expect(page.getByText('No hay actas pendientes')).toBeVisible();
  await page.getByRole('link', { name: 'Todas' }).click();
  await expect(page.getByRole('row').filter({ hasText: NOISE })).toContainText('Multa');
  await expect(page.getByRole('row').filter({ hasText: 'Perros ladrando' })).toContainText('Anulada');
});

test('la propietaria ve la multa resuelta en su portal', async () => {
  const { page } = pia;
  await page.reload();
  const card = acta(page, '7');
  await expect(card).toContainText('Multa');
  await expect(card.getByRole('region', { name: 'Resolución' })).toContainText('Se aplicó una multa de $ 50.000,00');
  await expect(card.getByRole('region', { name: 'Resolución' })).toContainText('según el reglamento');
  await shot(page, '05-multa-en-el-portal');
});
