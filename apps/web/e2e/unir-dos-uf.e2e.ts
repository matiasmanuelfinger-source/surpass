import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Unir dos UF: Paula, de la UF 7, compró la UF 8 de Sergio y las juntó. La administradora abre la
 * UF 7 y le une la 8: Sergio y su auto pasan a la 7, y la 8 queda en el padrón como «Unida a la UF
 * 7», sin opción de reactivarla. Una UF alquilada no se une, y la pantalla dice por qué.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const IRMA = { name: 'Irma Administradora', email: 'irma.unir@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

let irma: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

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

async function openLot(page: Page, code: string) {
  await nav(page).getByRole('link', { name: 'Padrón' }).click();
  await page.getByRole('link', { name: code, exact: true }).click();
  await expect(page.getByRole('heading', { name: `UF ${code}`, level: 1 })).toBeVisible();
}

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const communityId = (await post('/communities', { name: 'Los Ceibos que se Juntan' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo',
      '7;Paula Queda;30222111;propietario',
      '8;Sergio Vende;30222222;propietario',
      '9;Olga Alquila;30222333;propietario',
    ].join('\n'),
  });
  const lots = (await (await api.get(`${base}/lots`, { headers })).json()) as { id: string; code: string }[];
  const id = (code: string) => lots.find((l) => l.code === code)!.id;
  await post(`${base}/vehicles`, { plate: 'AC123BD', lotId: id('8'), brand: 'Fiat', model: 'Cronos', color: 'Gris' });
  const tenant = await post(`${base}/persons`, { fullName: 'Tito Inquilino', documentNumber: '30222444' });
  const until = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);
  await post(`${base}/lots/${id('9')}/residents`, { personId: tenant.id, kind: 'tenant', validUntil: until });
  const member = await post(`${base}/members`, { email: IRMA.email, fullName: IRMA.name, role: 'community_admin' });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  irma = await session(browser, IRMA.email);
});

test.afterAll(async () => {
  await irma?.context.close();
});

test('une la UF 8 a la 7: la gente y el auto pasan, y la 8 queda unida a la 7', async () => {
  const { page } = irma;
  await openLot(page, '7');
  const merge = page.getByRole('group', { name: 'Unir otra UF a esta' });
  await expect(merge.getByRole('button', { name: 'Unir a la UF 7' })).toBeDisabled();
  await merge.getByLabel('UF que se suma').selectOption({ label: 'UF 8' });
  await merge.getByRole('button', { name: 'Unir a la UF 7' }).click();
  await shot(page, '01-unir-la-uf-8');
  await merge.getByRole('button', { name: 'Sí, unir la UF 8 a la UF 7' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'se unió' })).toHaveText('La UF 8 se unió a la UF 7.');
  await expect(page.getByText('Sergio Vende')).toBeVisible();
  await expect(page.getByText('Paula Queda')).toBeVisible();
  await expect(page.getByText('AC123BD')).toBeVisible();
  await shot(page, '02-uf-7-con-todo');

  await nav(page).getByRole('link', { name: 'Padrón' }).click();
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: '8', exact: true }) });
  await expect(row).toContainText('Unida a la UF 7');
  await row.getByRole('link', { name: '8', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'UF 8', level: 1 })).toBeVisible();
  await expect(page.getByRole('note')).toContainText('Esta UF se unió a la UF 7 el');
  await expect(page.getByRole('button', { name: 'Reactivar la UF' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Unir otra UF a esta' })).toHaveCount(0);
  await shot(page, '03-uf-8-unida');
  await page.getByRole('note').getByRole('link', { name: 'UF 7' }).click();
  await expect(page.getByRole('heading', { name: 'UF 7', level: 1 })).toBeVisible();
  // La 8 ya no se ofrece para unir.
  await expect(
    page.getByRole('group', { name: 'Unir otra UF a esta' }).getByRole('option', { name: 'UF 8' }),
  ).toHaveCount(0);
});

test('una UF alquilada no se une, y la pantalla dice por qué', async () => {
  const { page } = irma;
  const merge = page.getByRole('group', { name: 'Unir otra UF a esta' });
  await merge.getByLabel('UF que se suma').selectOption({ label: 'UF 9' });
  await merge.getByRole('button', { name: 'Unir a la UF 7' }).click();
  await merge.getByRole('button', { name: 'Sí, unir la UF 9 a la UF 7' }).click();
  await expect(page.getByRole('region', { name: 'Unir otra UF a esta' }).locator('.aviso.error')).toHaveText(
    'La UF 9 está alquilada. Una UF no se une mientras rige un alquiler.',
  );
  await expect(page.getByText('Olga Alquila')).toHaveCount(0);
});
