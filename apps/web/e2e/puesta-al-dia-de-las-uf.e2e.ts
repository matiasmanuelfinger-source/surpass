import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Corregir y dar de baja una UF entera. La administración le cambia el número y la manzana a una
 * UF cargada mal, la da de baja con motivo (no se le puede cargar nada y en el padrón figura al
 * final, marcada), la ve en la auditoría y la reactiva. Una UF con gente vigente no se da de baja,
 * y la pantalla dice por qué.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const IRMA = { name: 'Irma Administradora', email: 'irma.uf@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

let irma: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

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
  const communityId = (await post('/communities', { name: 'Los Ceibos de las UF' })).id;
  const base = `/communities/${communityId}`;
  // La 41 se cargó por error: era la 41 bis, de la manzana 3, y después se unió con la 40.
  await post(`${base}/registry/import`, {
    csv: ['uf;manzana;nombre;documento;vinculo', '40;Manzana 3;Nora Titular;30111222;propietario', '41;;;;'].join('\n'),
  });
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

test('corrige el número y la manzana de una UF', async () => {
  const { page } = irma;
  await openLot(page, '41');
  const data = page.getByRole('form', { name: 'Datos de la UF' });
  await data.getByLabel('Número de UF').fill('41 bis');
  await data.getByLabel('Manzana').fill('Manzana 3');
  await data.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('heading', { name: 'UF 41 bis', level: 1 })).toBeVisible();
  await expect(page.locator('.encabezado p')).toContainText('Manzana 3');

  // Guardar sin cambiar nada no manda nada y lo dice.
  await data.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(data.locator('.aviso.error')).toHaveText('No cambiaste ningún dato.');
});

test('una UF con gente vigente no se da de baja, y la pantalla dice qué hacer', async () => {
  const { page } = irma;
  await openLot(page, '40');
  const retire = page.getByRole('group', { name: 'Dar de baja la UF' });
  await retire.getByLabel('Motivo').fill('Se unió con la 41 bis');
  await retire.getByRole('button', { name: 'Dar de baja la UF' }).click();
  await retire.getByRole('button', { name: 'Sí, dar de baja la UF 40' }).click();
  await expect(page.getByRole('region', { name: 'Dar de baja la UF' }).locator('.aviso.error')).toHaveText(
    'La UF tiene 1 persona vigente. Quitala del padrón de la UF antes de darla de baja.',
  );
  await expect(page.getByRole('note')).toHaveCount(0);
});

test('da de baja una UF vacía con motivo: no se le carga nada y en el padrón queda al final', async () => {
  const { page } = irma;
  await openLot(page, '41 bis');
  const retire = page.getByRole('group', { name: 'Dar de baja la UF' });
  await retire.getByLabel('Motivo').fill('Se unió con la UF 40');
  await retire.getByRole('button', { name: 'Dar de baja la UF' }).click();
  await retire.getByRole('button', { name: 'Sí, dar de baja la UF 41 bis' }).click();

  await expect(page.getByRole('note')).toContainText('Esta UF está dada de baja desde el');
  await expect(page.getByRole('note')).toContainText('Se unió con la UF 40');
  await expect(page.locator('.encabezado p')).toHaveText('Manzana 3, Dada de baja');
  await expect(page.getByText('Agregá al propietario')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agregar persona' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reactivar la UF' })).toBeVisible();
  await shot(page, '01-uf-dada-de-baja');

  await nav(page).getByRole('link', { name: 'Padrón' }).click();
  await expect(page.locator('.encabezado p')).toContainText('1 UF y 1 persona vinculada. 1 UF dada de baja.');
  const rows = page.getByRole('table').getByRole('row');
  await expect(rows.last()).toContainText('41 bis');
  await expect(rows.last()).toContainText('Dada de baja');
  await shot(page, '02-padron-con-uf-dada-de-baja');
});

test('la baja queda en la auditoría con su motivo, dicho en castellano', async () => {
  const { page } = irma;
  await nav(page).getByRole('link', { name: 'Auditoría' }).click();
  const retired = page.getByRole('row').filter({ hasText: 'Dio de baja una UF' });
  await expect(retired).toHaveCount(1);
  await expect(retired).toContainText('UF: 41 bis');
  await expect(retired).toContainText('Motivo: Se unió con la UF 40');
  const changed = page.getByRole('row').filter({ hasText: 'Cambió los datos de una UF' });
  await expect(changed).toContainText('Antes era la UF: 41');
  await expect(changed).toContainText('Qué cambió: Número de UF, Manzana');
});

test('se reactiva y vuelve a aceptar gente', async () => {
  const { page } = irma;
  await openLot(page, '41 bis');
  await page.getByRole('button', { name: 'Reactivar la UF' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Dar de baja la UF' })).toBeVisible();
  await nav(page).getByRole('link', { name: 'Padrón' }).click();
  await expect(page.locator('.encabezado p')).toHaveText('2 UF y 1 persona vinculada.');
});
