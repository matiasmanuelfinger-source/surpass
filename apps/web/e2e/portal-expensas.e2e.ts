import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Expensas: la UF 7 ya tiene una multa por ruidos. La administradora liquida el mes con el mismo
 * monto para las dos UF y corrige el de la UF 8. En la cuenta de la UF 7 registra un pago, lo anula
 * porque era de otra UF y registra el correcto. La propietaria ve la cuenta de su UF al día, con la
 * multa, la expensa y el pago. Después la administradora carga el coeficiente de cada UF y liquida
 * el mes siguiente con un total repartido y con interés por mora sobre lo vencido. La guardia no
 * ve expensas.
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
const PIA = { email: 'pia.expensas@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.expensas@example.com', role: 'community_admin' };
const GUS = { name: 'Gus Guardia', email: 'gus.expensas@example.com', role: 'guard' };

type Session = { context: BrowserContext; page: Page };
let pia: Session;
let ada: Session;
let gus: Session;
let communityId = '';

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
  communityId = (await post('/communities', { name: 'Los Robles de las Cuentas' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 1' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '7;Pía Propietaria;29555111;propietario',
      '8;Omar Ocho;29555222;propietario',
    ].join('\n'),
  });
  for (const who of [ADA, GUS]) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role: who.role });
    await activate(base, member.userId);
  }
  const persons = await (await api.get(`${base}/persons?search=29555111`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: PIA.email });
  await activate(base, access.userId);
  // Una multa ya resuelta contra la UF 7: pasa sola a su cuenta.
  const lots = await (await api.get(`${base}/infractions/lots`, { headers })).json();
  const uf7 = lots.find((l: { code: string }) => l.code === '7').id;
  const acta = await post(`${base}/infractions`, {
    lotId: uf7,
    category: 'noise',
    occurredAt: new Date(Date.now() - 3_600_000).toISOString(),
    description: 'Música fuerte después de la medianoche',
  });
  await post(`${base}/infractions/${acta.id}/decision`, { outcome: 'fined', fineAmount: 15000, reason: 'Reincide' });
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

const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Partes de las expensas' }).getByRole('link', { name }).click();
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
  pia = await session(browser, PIA.email);
  await fromHome(pia.page, 'Invitaciones');
  gus = await session(browser, GUS.email);
  await expect(gus.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  for (const who of [ada, pia, gus]) await who?.context.close();
});

test('la administradora ve la multa de la UF 7 y liquida el mes', async () => {
  const { page } = ada;
  await openFees(page);
  await expect(row(page, '7')).toContainText('Debe $ 15.000,00');
  await expect(row(page, '8')).toContainText('Al día');
  await expect(page.getByRole('link', { name: 'Descargar saldos' })).toHaveAttribute('href', /\/fees\/sheet$/);

  await tab(page, 'Liquidar un mes');
  const form = page.getByRole('form', { name: 'Liquidar un mes' });
  await form.getByLabel('Mismo monto para todas').fill('85.000');
  await form.getByRole('button', { name: 'Poner en todas' }).click();
  await expect(form.getByLabel('UF 7', { exact: true })).toHaveValue('85.000');
  await form.getByLabel('UF 8', { exact: true }).fill('92.000,50');
  await shot(page, '01-liquidar-el-mes');
  await form.getByRole('button', { name: 'Liquidar el mes' }).click();
  await expect(form.getByRole('status')).toContainText('2 UF por $ 177.000,50');
  await expect(page.getByRole('heading', { name: 'Meses liquidados' })).toBeVisible();

  // El mismo mes no se liquida dos veces.
  await form.getByLabel('UF 7', { exact: true }).fill('1');
  await form.getByRole('button', { name: 'Liquidar el mes' }).click();
  await expect(form.getByRole('alert')).toContainText('Ese mes ya está liquidado.');

  await tab(page, 'Saldos');
  await expect(row(page, '7')).toContainText('Debe $ 100.000,00');
  await expect(row(page, '8')).toContainText('Debe $ 92.000,50');
});

test('registra un pago, lo anula con motivo y registra el correcto', async () => {
  const { page } = ada;
  await row(page, '7').getByRole('link', { name: 'UF 7' }).click();
  await expect(page.getByRole('heading', { name: 'Cuenta de la UF 7', level: 1 })).toBeVisible();
  const pay = page.getByRole('form', { name: 'Registrar un pago' });
  await pay.getByLabel('Monto').fill('50.000');
  await pay.getByLabel('Comprobante (opcional)').fill('Operación 123');
  await pay.getByRole('button', { name: 'Registrar el pago' }).click();
  await expect(pay.getByRole('status')).toContainText('Registraste un pago de $ 50.000,00 de la UF 7');
  await expect(account(page, '7')).toContainText('Debe $ 50.000,00');

  const payment = account(page, '7').getByRole('row').filter({ hasText: 'Operación 123' });
  await payment.getByRole('button', { name: 'Anular' }).click();
  await payment.getByLabel('Motivo').fill('Era de la UF 8');
  await payment.getByRole('button', { name: 'Sí, anular' }).click();
  await expect(account(page, '7')).toContainText('Debe $ 100.000,00');
  await expect(account(page, '7').getByRole('row').filter({ hasText: 'Motivo: Era de la UF 8' })).toHaveCount(1);
  await expect(payment).toContainText('Anulado');

  await pay.getByLabel('Monto').fill('100.000');
  await pay.getByLabel('Medio').selectOption({ label: 'Efectivo' });
  await pay.getByRole('button', { name: 'Registrar el pago' }).click();
  await expect(account(page, '7')).toContainText('Al día');
  await shot(page, '02-cuenta-de-la-uf');
});

test('la propietaria ve la cuenta de su UF al día, con la multa, la expensa y el pago', async () => {
  const { page } = pia;
  await openFees(page);
  const mine = account(page, '7');
  await expect(mine).toContainText('Al día');
  await expect(mine).toContainText('Multa: ruidos molestos');
  await expect(mine).toContainText(/Expensas \d\d\/\d{4}/);
  await expect(mine).toContainText('Efectivo del');
  await expect(account(page, '8')).toHaveCount(0);
  await expect(mine.getByRole('button', { name: 'Anular' })).toHaveCount(0);
  await shot(page, '03-mis-expensas');
});

test('carga el coeficiente de cada UF y liquida un total con interés por mora', async () => {
  // Una multa nueva para la UF 8: vence en el acto, así queda deuda vencida.
  const api = await request.newContext({ baseURL: E2E_API_URL });
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const base = `/communities/${communityId}`;
  const lots = await (await api.get(`${base}/infractions/lots`, { headers })).json();
  const uf8 = lots.find((l: { code: string }) => l.code === '8').id;
  const acta = await (
    await api.post(`${base}/infractions`, {
      headers,
      data: {
        lotId: uf8,
        category: 'noise',
        occurredAt: new Date(Date.now() - 3_600_000).toISOString(),
        description: 'Fiesta hasta la mañana',
      },
    })
  ).json();
  const decided = await api.post(`${base}/infractions/${acta.id}/decision`, {
    headers,
    data: { outcome: 'fined', fineAmount: 10000, reason: 'Reincide' },
  });
  expect(decided.ok()).toBe(true);
  await api.dispose();

  const { page } = ada;
  await openFees(page);
  await tab(page, 'Liquidar un mes');
  const form = page.getByRole('form', { name: 'Liquidar un mes' });
  await form.getByLabel('Un total repartido por coeficiente').check();
  await form.getByLabel('UF 7', { exact: true }).fill('60');
  await form.getByLabel('UF 8', { exact: true }).fill('40');
  await expect(form).toContainText('Suman 100 %');
  await form.getByRole('button', { name: 'Guardar coeficientes' }).click();
  await expect(form.getByRole('status').filter({ hasText: 'Guardaste los coeficientes.' })).toBeVisible();

  // El mes que sigue al ya liquidado.
  const [year, month] = (await form.getByLabel('Mes', { exact: true }).inputValue()).split('-').map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  await form.getByLabel('Mes', { exact: true }).fill(next);
  await form.getByLabel('Total del mes').fill('200.000');
  await form.getByLabel('Interés por mora (%)').fill('3');
  await shot(page, '04-liquidar-por-coeficiente');
  await form.getByRole('button', { name: 'Liquidar el mes' }).click();
  await expect(form.getByRole('status').filter({ hasText: 'Liquidaste' })).toContainText(
    '2 UF por $ 200.000,00. Interés por mora: $ 300,00.',
  );

  await tab(page, 'Saldos');
  await expect(row(page, '7')).toContainText('Debe $ 120.000,00');
  await expect(row(page, '8')).toContainText('Debe $ 182.300,50');
  await row(page, '8').getByRole('link', { name: 'UF 8' }).click();
  await expect(account(page, '8')).toContainText('Interés por mora');
  await expect(account(page, '8')).toContainText('3 % sobre $ 10.000,00 vencidos');
});

test('la administración elige cobrar el interés por día de atraso', async () => {
  const { page } = ada;
  await openFees(page);
  await tab(page, 'Liquidar un mes');
  const form = page.getByRole('form', { name: 'Liquidar un mes' });
  const [year, month] = (await form.getByLabel('Mes', { exact: true }).inputValue()).split('-').map(Number);
  // Dos meses después del que muestra: el siguiente ya lo liquidó la prueba anterior.
  const after = new Date(Date.UTC(year, month + 1, 1));
  const next = `${after.getUTCFullYear()}-${String(after.getUTCMonth() + 1).padStart(2, '0')}`;
  await form.getByLabel('Mes', { exact: true }).fill(next);
  await form.getByLabel('Un total repartido por coeficiente').check();
  await form.getByLabel('Total del mes').fill('200.000');
  await form.getByLabel('Cómo se cuenta el interés').selectOption({ label: 'Por día de atraso' });
  await expect(form).toContainText('Por cada día de atraso de lo vencido, hasta 1 % por día.');
  await form.getByLabel('Interés por mora (%)').fill('2');
  await form.getByRole('button', { name: 'Liquidar el mes' }).click();
  await expect(form.getByRole('alert')).toContainText('Por día, el interés puede ser hasta 1 %.');
  await form.getByLabel('Interés por mora (%)').fill('0,1');
  await shot(page, '05-liquidar-con-interes-diario');
  await form.getByRole('button', { name: 'Liquidar el mes' }).click();
  await expect(form.getByRole('status').filter({ hasText: 'Liquidaste' })).toContainText('2 UF por $ 200.000,00.');
});

test('la guardia no ve expensas', async () => {
  await expect(nav(gus.page).getByRole('link', { name: 'Expensas' })).toHaveCount(0);
});
