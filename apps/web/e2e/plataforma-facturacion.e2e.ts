import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Consola de facturación de SurPass. La plataforma fija el precio del plan Completo, le da ese
 * plan a un barrio de una empresa de seguridad (se le factura a la empresa), factura el mes
 * (2 UF con gente más la puesta en marcha), registra el pago y ve la factura pagada. La
 * administración del barrio no ve la facturación.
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
const BARRIO = 'Las Acacias de la Factura';
const EMPRESA = 'Custodia Sur SRL';
const ADA = { name: 'Ada Administradora', email: 'ada.facturacion@example.com', role: 'community_admin' };

type Session = { context: BrowserContext; page: Page };
let root: Session;
let ada: Session;

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const org = await post('/organizations', { name: EMPRESA });
  const communityId = (await post('/communities', { name: BARRIO, organizationId: org.id })).id;
  const base = `/communities/${communityId}`;
  // Dos UF con gente y una vacía, que no se cobra.
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo', '1;Ana Uno;32111111;propietario', '2;Beto Dos;32111222;propietario'].join(
      '\n',
    ),
  });
  await post(`${base}/lots`, { code: '3' });
  const member = await post(`${base}/members`, { email: ADA.email, fullName: ADA.name, role: ADA.role });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
}

async function session(browser: Browser, email: string, password: string) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const subscriptionRow = (page: Page) => page.getByRole('row').filter({ hasText: BARRIO }).filter({ hasText: EMPRESA });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  root = await session(browser, SUPER_ADMIN.email, SUPER_ADMIN.password);
  await expect(root.page.getByRole('heading', { name: 'Barrios', level: 1 })).toBeVisible();
  ada = await session(browser, ADA.email, PASSWORD);
  await expect(ada.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  for (const who of [root, ada]) await who?.context.close();
});

test('la plataforma fija el precio del plan Completo', async () => {
  const { page } = root;
  await nav(page).getByRole('link', { name: 'Facturación' }).click();
  await expect(page.getByRole('heading', { name: 'Facturación', level: 1 })).toBeVisible();
  const plan = page.getByRole('form', { name: 'Plan Completo' });
  await plan.getByLabel('Precio por UF al mes').fill('3.500');
  await plan.getByLabel('Puesta en marcha').fill('250.000');
  await plan.getByRole('button', { name: 'Guardar el precio' }).click();
  await expect(plan.getByRole('status')).toContainText('Guardaste el precio del plan Completo.');
  await expect(plan.getByLabel('Precio por UF al mes')).toHaveValue('3.500');
});

test('le da el plan al barrio, facturado a su empresa de seguridad', async () => {
  const { page } = root;
  const row = subscriptionRow(page);
  await expect(row).toContainText('Sin abono');
  await expect(row.getByRole('cell').nth(2)).toHaveText('2');
  await row.getByRole('button', { name: 'Dar de alta' }).click();
  const form = page.getByRole('form', { name: `Abono de ${BARRIO}` });
  await form.getByLabel('Plan').selectOption({ label: 'Completo' });
  await form.getByLabel('Se factura').selectOption({ label: 'A la organización' });
  await form.getByRole('button', { name: 'Guardar el abono' }).click();
  await expect(row).toContainText('Completo');
  await expect(row).toContainText('A la organización');
  await expect(row).toContainText('Desde el 01/');
});

test('factura el mes: dos UF con gente y la puesta en marcha', async () => {
  const { page } = root;
  await page.getByRole('button', { name: /^Facturar / }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Listo: 1 factura por $ 257.000,00.' })).toBeVisible();
  const invoice = page.getByRole('row').filter({ hasText: EMPRESA }).filter({ hasText: 'Pendiente' });
  await expect(invoice).toContainText(BARRIO);
  await expect(invoice).toContainText('$ 257.000,00');
  await expect(invoice).toContainText('Con puesta en marcha');
  await expect(page.getByText('1 factura por $ 257.000,00: cobrado $ 0,00, pendiente $ 257.000,00.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Descargar planilla' })).toHaveAttribute(
    'href',
    /\/platform\/billing\/invoices\/sheet\?period=\d{4}-\d{2}$/,
  );
  await shot(page, '01-facturar-el-mes');

  // Facturar otra vez el mismo mes no repite la factura.
  await page.getByRole('button', { name: /^Facturar / }).click();
  await expect(page.getByRole('status').filter({ hasText: 'No había barrios para facturar' })).toBeVisible();
});

test('registra el pago y la factura queda pagada', async () => {
  const { page } = root;
  const invoice = page.getByRole('row').filter({ hasText: EMPRESA }).filter({ hasText: 'Pendiente' });
  await invoice.getByRole('button', { name: 'Registrar pago' }).click();
  await invoice.getByLabel('Comprobante (opcional)').fill('Transferencia 4411');
  await invoice.getByRole('button', { name: 'Guardar el pago' }).click();
  const paid = page.getByRole('row').filter({ hasText: EMPRESA }).filter({ hasText: 'Pagada' });
  await expect(paid).toContainText('Transferencia 4411');
  await expect(page.getByText('cobrado $ 257.000,00, pendiente $ 0,00.')).toBeVisible();
  await shot(page, '02-factura-pagada');
});

test('la administración del barrio no ve la facturación', async () => {
  const { page } = ada;
  await expect(nav(page).getByRole('link', { name: 'Facturación' })).toHaveCount(0);
  await page.goto('/facturacion');
  await expect(page.getByRole('heading', { name: 'Esta página no existe o no tenés acceso' })).toBeVisible();
});
