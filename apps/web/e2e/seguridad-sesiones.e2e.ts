import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido del cierre de sesiones: la administración le cierra todas las sesiones a un guardia
 * que dejó el puesto abierto, sin cambiarle la contraseña; y una administradora cierra las suyas
 * en todos los dispositivos desde Mi cuenta.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const SARA = { name: 'Sara Administradora', email: 'sara.sesiones@example.com' };
const TITO = { name: 'Tito Guardia', email: 'tito.sesiones@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

let sara: { context: BrowserContext; page: Page };
let communityId = '';

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  await expect(page).not.toHaveURL(/\/ingresar/);
}

async function newPage(browser: Browser) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  return { context, page: await context.newPage() };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Lomas de la Sesión' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita única' });
  for (const [who, role] of [
    [SARA, 'community_admin'],
    [TITO, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  sara = await newPage(browser);
  await login(sara.page, SARA.email);
});

test.afterAll(async () => {
  await sara?.context.close();
});

test('la administración le cierra todas las sesiones a un guardia sin cambiarle la contraseña', async ({ browser }) => {
  // Tito dejó el panel abierto en la computadora del puesto y en su teléfono.
  const atThePost = await newPage(browser);
  const onThePhone = await newPage(browser);
  await login(atThePost.page, TITO.email);
  await login(onThePhone.page, TITO.email);

  const { page } = sara;
  await nav(page).getByRole('link', { name: 'Usuarios' }).click();
  // Las propias se cierran desde Mi cuenta, no desde la lista.
  await expect(
    page.getByRole('row', { name: new RegExp(SARA.name) }).getByRole('button', { name: 'Cerrar sus sesiones' }),
  ).toHaveCount(0);
  const row = page.getByRole('row', { name: new RegExp(TITO.name) });
  await row.getByText('Acciones', { exact: true }).click();
  await row.getByRole('button', { name: 'Cerrar sus sesiones' }).click();
  await row.getByRole('button', { name: `Sí, cerrar las sesiones de ${TITO.name}` }).click();
  await expect(page.getByRole('status')).toHaveText(
    `Se cerraron todas las sesiones de ${TITO.name}. Su contraseña no cambió: para seguir, vuelve a ingresar con la misma.`,
  );
  await shot(page, '01-usuarios-sesiones-cerradas');

  for (const device of [atThePost, onThePhone]) {
    await device.page.goto(`/b/${communityId}/guardia`);
    await expect(device.page).toHaveURL(/\/ingresar$/);
  }
  // Con la misma contraseña vuelve a entrar.
  await login(atThePost.page, TITO.email);
  await expect(atThePost.page.getByRole('heading', { level: 1 })).toBeVisible();
  await atThePost.context.close();
  await onThePhone.context.close();
});

test('desde Mi cuenta se cierra la sesión en todos los dispositivos', async ({ browser }) => {
  const otherComputer = await newPage(browser);
  await login(otherComputer.page, SARA.email);

  const { page } = sara;
  await page.getByRole('link', { name: 'Mi cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Mi cuenta', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lo que hacés en SurPass' })).toContainText(
    'Administrador del barrio en Lomas de la Sesión',
  );
  await shot(page, '02-mi-cuenta');
  const sessions = page.getByRole('region', { name: 'Sesiones abiertas' });
  await sessions.getByRole('button', { name: 'Cerrar la sesión en todos los dispositivos' }).click();
  await sessions.getByRole('button', { name: 'Sí, cerrar todas mis sesiones' }).click();
  await expect(page).toHaveURL(/\/ingresar\?cerrado=sesiones$/);
  await expect(page.getByRole('status')).toHaveText(
    'Cerraste la sesión en todos los dispositivos. Para seguir, ingresá de nuevo.',
  );
  await shot(page, '03-ingresar-sesiones-cerradas');

  await otherComputer.page.goto('/');
  await expect(otherComputer.page).toHaveURL(/\/ingresar$/);
  await otherComputer.context.close();

  await login(page, SARA.email);
  await fromHome(page, 'Padrón');
});
