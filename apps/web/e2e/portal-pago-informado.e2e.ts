import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome, openNew } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { portrait } from './pictures';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Pago informado: la UF 7 debe una multa de $ 15.000. La propietaria pagó por transferencia e
 * informa el pago desde el portal con el PDF del banco; por error informa otro con una foto. La
 * administradora ve en el inicio que hay pagos para revisar, mira el comprobante, rechaza el
 * equivocado con motivo y acepta el bueno, que entra solo a la cuenta. La propietaria ve los dos
 * revisados y la UF al día.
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
const PIA = { email: 'pia.informa@example.com' };
const ADA = { name: 'Ada Revisora', email: 'ada.informados@example.com', role: 'community_admin' };
const BANK_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
);

type Session = { context: BrowserContext; page: Page };
let pia: Session;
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
  const communityId = (await post('/communities', { name: 'Los Robles de los Comprobantes' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo', '7;Pía Pagadora;29666111;propietario'].join('\n'),
  });
  const member = await post(`${base}/members`, { email: ADA.email, fullName: ADA.name, role: ADA.role });
  await activate(base, member.userId);
  const persons = await (await api.get(`${base}/persons?search=29666111`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: PIA.email });
  await activate(base, access.userId);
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

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const account = (page: Page, uf: string) => page.getByRole('article', { name: `Cuenta de la UF ${uf}` });
const reported = (page: Page) => page.getByRole('list', { name: 'Pagos informados' }).getByRole('listitem');

async function openFees(page: Page) {
  await nav(page).getByRole('link', { name: 'Expensas' }).click();
  await expect(page.getByRole('heading', { name: 'Expensas', level: 1 })).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  pia = await session(browser, PIA.email);
  await fromHome(pia.page, 'Expensas');
});

test.afterAll(async () => {
  for (const who of [ada, pia]) await who?.context.close();
});

test('la propietaria informa una transferencia con el PDF del banco', async () => {
  const { page } = pia;
  await expect(account(page, '7')).toContainText('Debe $ 15.000,00');

  await openNew(page, 'Informar un pago');
  const form = page.getByRole('form', { name: 'Informar un pago' });
  await form.getByLabel('Monto').fill('15.000');
  await form.getByLabel('Número de operación (opcional)').fill('Operación 777');
  await form.getByLabel('Nota para la administración (opcional)').fill('Multa de ruidos');
  // Sin comprobante no sale.
  await form.getByRole('button', { name: 'Informar el pago' }).click();
  await expect(form.getByRole('alert')).toContainText('Adjuntá el comprobante');

  await form.getByLabel('Comprobante (PDF o foto)').setInputFiles({
    name: 'transferencia.pdf',
    mimeType: 'application/pdf',
    buffer: BANK_PDF,
  });
  await shot(page, '01-informar-un-pago');
  await form.getByRole('button', { name: 'Informar el pago' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Informaste un pago' })).toContainText(
    'Informaste un pago de $ 15.000,00 para la UF 7.',
  );
  await expect(reported(page)).toHaveCount(1);
  await expect(reported(page).first()).toContainText('Para revisar');
  // Informar no cambia el saldo: lo cambia la administración al aceptarlo.
  await expect(account(page, '7')).toContainText('Debe $ 15.000,00');

  // Uno equivocado, con una foto.
  await openNew(page, 'Informar un pago');
  await form.getByLabel('Monto').fill('9.999');
  await form.getByLabel('Cómo pagaste').selectOption({ label: 'Cheque' });
  await form.getByLabel('Comprobante (PDF o foto)').setInputFiles({
    name: 'cheque.png',
    mimeType: 'image/png',
    buffer: portrait(),
  });
  await form.getByRole('button', { name: 'Informar el pago' }).click();
  await expect(page.getByRole('status').filter({ hasText: '$ 9.999,00' })).toBeVisible();
  await expect(reported(page)).toHaveCount(2);
  await shot(page, '02-pagos-informados');
});

test('la administradora rechaza el equivocado y acepta el bueno, que entra a la cuenta', async ({ browser }) => {
  ada = await session(browser, ADA.email);
  const { page } = ada;
  const card = page.getByRole('link', { name: /^Pagos informados para revisar/ });
  await expect(card).toContainText('2');
  await card.click();
  await expect(page.getByRole('heading', { name: 'Expensas', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Partes de las expensas' }).getByRole('link', { name: 'Pagos informados (2)' }),
  ).toHaveAttribute('aria-current', 'page');

  const toReview = page.getByRole('list', { name: 'Pagos para revisar' }).getByRole('listitem');
  await expect(toReview).toHaveCount(2);
  const good = toReview.filter({ hasText: 'Operación 777' });
  await expect(good).toContainText('Transferencia');
  await expect(good).toContainText('lo informó');
  await expect(good).toContainText('«Multa de ruidos»');

  // El comprobante lo sirve solo la API, sin guardarlo en el navegador.
  const href = await good.getByRole('link', { name: 'Ver el comprobante' }).getAttribute('href');
  const file = await page.request.get(href!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toContain('application/pdf');
  expect(file.headers()['cache-control']).toContain('no-store');
  await shot(page, '03-pagos-para-revisar');

  await page.getByRole('button', { name: 'Rechazar el pago de $ 9.999,00 de la UF 7' }).click();
  const reject = page.getByRole('form', { name: 'Rechazar el pago de $ 9.999,00 de la UF 7' });
  await reject.getByLabel('Por qué lo rechazás').fill('No llegó ningún cheque');
  await reject.getByRole('button', { name: 'Rechazar el pago' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Rechazaste' })).toContainText('Rechazaste el pago de $ 9.999,00 de la UF 7');

  await page.getByRole('button', { name: 'Aceptar el pago de $ 15.000,00 de la UF 7' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Aceptaste' })).toContainText('Aceptaste el pago de $ 15.000,00 de la UF 7');
  await expect(page.getByText('No hay pagos para revisar')).toBeVisible();
  const done = page.getByRole('list', { name: 'Pagos revisados' }).getByRole('listitem');
  await expect(done).toHaveCount(2);
  await expect(done.filter({ hasText: 'Operación 777' })).toContainText('Aceptado');
  await expect(done.filter({ hasText: '$ 9.999,00' })).toContainText('Motivo del rechazo: No llegó ningún cheque');
  await shot(page, '04-pagos-revisados');

  await page.getByRole('navigation', { name: 'Partes de las expensas' }).getByRole('link', { name: 'Saldos' }).click();
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'UF 7', exact: true }) });
  await expect(row).toContainText('Al día');
});

test('la propietaria ve los dos revisados y la UF al día', async () => {
  const { page } = pia;
  await openFees(page);
  await expect(account(page, '7')).toContainText('Al día');
  await expect(account(page, '7')).toContainText('Pago informado');
  await expect(reported(page).filter({ hasText: 'Operación 777' })).toContainText('Aceptado');
  await expect(reported(page).filter({ hasText: '$ 9.999,00' })).toContainText('Rechazado');
  await expect(reported(page).filter({ hasText: '$ 9.999,00' })).toContainText('No llegó ningún cheque');
  await shot(page, '05-mis-pagos-revisados');
});
