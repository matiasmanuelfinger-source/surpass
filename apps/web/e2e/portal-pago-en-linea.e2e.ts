import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Cobro de expensas en línea, con pagos simulados (en la PC de pruebas no hay dirección pública
 * para los avisos de Mercado Pago). La administradora elige el cobro simulado; la propietaria de
 * la UF 3 paga su saldo, aprueba el pago en la pantalla que hace de Mercado Pago y vuelve a sus
 * expensas con la cuenta al día. La administradora ve la UF al día y el pago a nombre de Mercado Pago.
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
const PAZ = { email: 'paz.pagos@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.pagos@example.com', role: 'community_admin' };

type Session = { context: BrowserContext; page: Page };
let paz: Session;
let ada: Session;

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
  const communityId = (await post('/communities', { name: 'Las Lomas del Pago' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '3;Paz Propietaria;31444111;propietario',
      '4;Iván Cuatro;31444222;propietario',
    ].join('\n'),
  });
  const member = await post(`${base}/members`, { email: ADA.email, fullName: ADA.name, role: ADA.role });
  await activate(base, member.userId);
  const persons = await (await api.get(`${base}/persons?search=31444111`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: PAZ.email });
  await activate(base, access.userId);
  const lots = await (await api.get(`${base}/fees/lots`, { headers })).json();
  const items = lots.map((l: { lotId: string }) => ({ lotId: l.lotId, amount: 120000 }));
  await post(`${base}/fees/periods`, { period: '2026-11', dueDate: '2026-11-10', items });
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
const row = (page: Page, uf: string) =>
  page.getByRole('row').filter({ has: page.getByRole('link', { name: `UF ${uf}`, exact: true }) });
const account = (page: Page, uf: string) => page.getByRole('article', { name: `Cuenta de la UF ${uf}` });

async function openFees(page: Page) {
  await nav(page).getByRole('link', { name: 'Expensas' }).click();
  await expect(page.getByRole('heading', { name: 'Expensas', level: 1 })).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  ada = await session(browser, ADA.email);
  await fromHome(ada.page, 'Padrón');
  paz = await session(browser, PAZ.email);
  await fromHome(paz.page, 'Invitaciones');
});

test.afterAll(async () => {
  for (const who of [ada, paz]) await who?.context.close();
});

test('sin cobro en línea la propietaria no ve el botón para pagar', async () => {
  const { page } = paz;
  await openFees(page);
  await expect(account(page, '3')).toContainText('Debe $ 120.000,00');
  await expect(page.getByRole('button', { name: /^Pagar/ })).toHaveCount(0);
});

test('la administradora elige el cobro simulado: Mercado Pago pide SurPass publicado en internet', async () => {
  const { page } = ada;
  await openFees(page);
  await page.getByRole('navigation', { name: 'Partes de las expensas' }).getByRole('link', { name: 'Cobro en línea' }).click();
  const form = page.getByRole('form', { name: 'Cobro en línea' });
  await expect(form).toContainText('El barrio todavía no cobra en línea');
  await expect(form.getByLabel('Con la cuenta de Mercado Pago del barrio')).toBeDisabled();
  await expect(form).toContainText('SurPass tiene que estar publicado en internet');
  await form.getByLabel('Pagos simulados, para probar sin cuenta').check();
  await form.getByRole('button', { name: 'Guardar cómo cobra el barrio' }).click();
  await expect(form.getByRole('status')).toContainText('Listo: guardaste cómo cobra el barrio.');
  await expect(form).toContainText('El barrio prueba el cobro en línea con pagos simulados');
  await shot(page, '01-cobro-en-linea');
});

test('la propietaria paga una parte del saldo y le queda el resto', async () => {
  const { page } = paz;
  await page.reload();
  const mine = account(page, '3');
  await mine.getByRole('button', { name: 'Pagar una parte' }).click();
  const form = mine.getByRole('form', { name: 'Pagar una parte del saldo' });
  await form.getByLabel('Monto a pagar').fill('200.000');
  await expect(form.getByRole('button', { name: 'Pagar $ 200.000,00 (simulado)' })).toBeDisabled();
  await form.getByLabel('Monto a pagar').fill('20.000');
  await shot(page, '02b-pagar-una-parte');
  await form.getByRole('button', { name: 'Pagar $ 20.000,00 (simulado)' }).click();
  const summary = page.getByRole('region', { name: 'Lo que vas a pagar' });
  await expect(summary).toContainText('$ 20.000,00');
  await summary.getByRole('button', { name: 'Aprobar el pago' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Tu pago de $ 20.000,00 entró a la cuenta de la UF 3.' }),
  ).toBeVisible();
  await expect(mine).toContainText('Debe $ 100.000,00');
});

test('la propietaria paga el saldo de su UF y vuelve con la cuenta al día', async () => {
  const { page } = paz;
  await page.reload();
  const mine = account(page, '3');
  await expect(page.getByText('Podés pagar tu saldo en línea.')).toBeVisible();
  await shot(page, '02-pagar-desde-el-portal');
  await mine.getByRole('button', { name: 'Pagar $ 100.000,00 (simulado)' }).click();

  await expect(page.getByRole('heading', { name: 'Pago simulado', level: 1 })).toBeVisible();
  const summary = page.getByRole('region', { name: 'Lo que vas a pagar' });
  await expect(summary).toContainText('Expensas de la UF 3');
  await expect(summary).toContainText('$ 100.000,00');
  await shot(page, '03-pago-simulado');
  await summary.getByRole('button', { name: 'Aprobar el pago' }).click();

  await expect(page.getByRole('heading', { name: 'Expensas', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Tu pago de $ 100.000,00 entró a la cuenta de la UF 3.' }),
  ).toBeVisible();
  await expect(mine).toContainText('Al día');
  await expect(mine).toContainText('Pago en línea');
  await expect(mine).toContainText('Mercado Pago del');
  await expect(mine.getByRole('button', { name: /^Pagar/ })).toHaveCount(0);
  await shot(page, '04-pago-acreditado');
});

test('la administradora ve la UF al día y el pago en su cuenta', async () => {
  const { page } = ada;
  await page.reload();
  await page.getByRole('navigation', { name: 'Partes de las expensas' }).getByRole('link', { name: 'Saldos' }).click();
  await expect(row(page, '3')).toContainText('Al día');
  await expect(row(page, '4')).toContainText('Debe $ 120.000,00');
  await row(page, '3').getByRole('link', { name: 'UF 3' }).click();
  const payment = account(page, '3').getByRole('row').filter({ hasText: 'Pago en línea' }).first();
  await expect(payment).toContainText('Pago simulado');
  await expect(page.getByRole('form', { name: 'Registrar un pago' }).getByLabel('Medio')).not.toContainText(
    'Mercado Pago',
  );
});
