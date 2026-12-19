import { join } from 'node:path';
import { BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Padrón desde Excel: la administración elige el .xlsx tal como lo guardó Excel, sin pasarlo a
 * CSV. Se lee la primera hoja, con documentos y teléfonos como números y fechas de Excel, y se
 * importa igual que un CSV. Un .xls viejo se rechaza diciendo cómo guardarlo.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const FIXTURE = join(__dirname, '..', 'test', 'fixtures', 'padron-openpyxl.xlsx');

let communityId = '';
let root: { context: BrowserContext; page: Page };

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const res = await api.post('/communities', { data: { name: 'Los Tilos del Excel' }, headers });
  expect(res.ok(), await res.text()).toBe(true);
  communityId = (await res.json()).id;
  await api.dispose();

  const context = await browser.newContext({ locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(SUPER_ADMIN.email);
  await page.getByLabel('Contraseña').fill(SUPER_ADMIN.password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, SUPER_ADMIN.email);
  root = { context, page };
});

test.afterAll(async () => {
  await root?.context.close();
});

test('un .xls viejo se rechaza diciendo cómo guardarlo', async () => {
  const { page } = root;
  await page.goto(`/b/${communityId}/padron/importar`);
  await page.getByLabel('Planilla de Excel o CSV').setInputFiles({
    name: 'padron-viejo.xls',
    mimeType: 'application/vnd.ms-excel',
    buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  });
  await expect(page.locator('.aviso.error')).toContainText('Guardalo como «Libro de Excel (.xlsx)»');
});

test('la planilla de Excel se revisa e importa como un CSV', async () => {
  const { page } = root;
  await page.getByLabel('Planilla de Excel o CSV').setInputFiles(FIXTURE);
  await expect(page.getByRole('heading', { name: 'Esto es lo que se va a cargar' })).toBeVisible();
  // UF, personas, vínculos con UF y vehículos, en ese orden.
  await expect(page.locator('.resumen dd')).toHaveText([/^2/, /^3/, /^3/, /^1/]);
  await shot(page, '01-padron-desde-excel');

  await page.getByRole('button', { name: 'Confirmar la importación' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Importación terminada.' })).toBeVisible();
  await page.getByRole('link', { name: 'Ver el padrón' }).click();
  await expect(page.getByText('2 UF y 3 personas vinculadas.')).toBeVisible();

  // El documento llega entero y la fecha de Excel como día argentino.
  await page.getByRole('row', { name: /^15 / }).getByRole('link').first().click();
  const carla = page.getByRole('row', { name: /Carla Ruiz/ });
  await expect(carla).toContainText('28999888');
  await expect(carla).toContainText('Del 01/03/2026 al 28/02/2027');
  await page.goBack();
  await page.getByRole('row', { name: /^12 / }).getByRole('link').first().click();
  await expect(page.getByText('Beto "el Tano" Pérez; hijo')).toBeVisible();
  await shot(page, '02-uf-importada');
});
