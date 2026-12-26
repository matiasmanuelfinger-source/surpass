import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la recuperación de contraseña: un guardia la olvida y se queda frenado por los
 * intentos fallidos; la administración le genera un enlace desde Usuarios; con el enlace elige una
 * nueva, la sesión que tenía abierta en otra computadora se cierra, y vuelve a ingresar. Lo mismo
 * para una propietaria, desde la ficha de su UF.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const NEW_PASSWORD = 'otra frase nueva para entrar';
const INES = { name: 'Inés Administradora', email: 'ines.clave@example.com' };
const RAUL = { name: 'Raúl Guardia', email: 'raul.clave@example.com' };
const OLGA = { name: 'Olga Propietaria', email: 'olga.clave@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 800 };

let ines: { context: BrowserContext; page: Page };
let resetUrl = '';

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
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
  const tokenOf = async (credentials: { email: string; password: string }) =>
    (await apiToken(api, credentials));
  const headers = { Authorization: `Bearer ${await tokenOf(SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => {
    const res = await api.get(path, { headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };

  const communityId = (await post('/communities', { name: 'Altos de la Clave' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita única' });
  await post(`${base}/registry/import`, { csv: ['lote;nombre;documento;vinculo', '3;Olga Propietaria;25111222;propietario'].join('\n') });
  for (const [who, role] of [
    [INES, 'community_admin'],
    [RAUL, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const olga = (await get(`${base}/persons?search=25111222`))[0];
  const access = await post(`${base}/members/residents`, { personId: olga.id, email: OLGA.email });
  await activate(base, access.userId);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  ines = await newPage(browser);
  await login(ines.page, INES.email);
  await fromHome(ines.page, 'Padrón');
});

test.afterAll(async () => {
  await ines?.context.close();
});

test('desde el ingreso se avisa a la administración que te olvidaste la contraseña', async ({ page }) => {
  await page.goto('/ingresar');
  await page.getByRole('button', { name: 'Olvidé mi contraseña' }).click();
  const form = page.getByRole('form', { name: 'Olvidé mi contraseña' });
  await form.getByLabel('Correo').fill(RAUL.email);
  await form.getByRole('button', { name: 'Avisar a la administración' }).click();
  await expect(form.getByRole('status')).toHaveText(
    'Si ese correo tiene una cuenta, la administración de tu barrio ya sabe que pediste cambiar la contraseña. Te va a mandar un enlace.',
  );
  await shot(page, '00-olvide-mi-contrasena');
  // Un correo sin cuenta recibe lo mismo: no se puede averiguar quién tiene cuenta.
  await page.getByRole('button', { name: 'Volver a ingresar' }).click();
  await page.getByRole('button', { name: 'Olvidé mi contraseña' }).click();
  await form.getByLabel('Correo').fill('nadie.tiene.este@example.com');
  await form.getByRole('button', { name: 'Avisar a la administración' }).click();
  await expect(form.getByRole('status')).toContainText('Si ese correo tiene una cuenta');
});

test('el guardia que olvidó su contraseña queda frenado y la administración le genera un enlace', async ({ browser }) => {
  const raul = await newPage(browser);
  for (let i = 0; i < 5; i++) {
    await login(raul.page, RAUL.email, `clave equivocada ${i}`);
    await expect(raul.page.locator('p[role=alert]')).toBeVisible();
  }
  await login(raul.page, RAUL.email);
  await expect(raul.page.locator('p[role=alert]')).toHaveText('Demasiados intentos fallidos. Esperá 15 minutos y probá de nuevo.');
  await raul.context.close();

  const { page } = ines;
  await nav(page).getByRole('link', { name: 'Usuarios' }).click();
  const row = page.getByRole('row', { name: new RegExp(RAUL.name) });
  await expect(row).toContainText('Activa');
  await expect(row).toContainText('Pidió una contraseña nueva');
  await expect(page.getByRole('status').filter({ hasText: `${RAUL.name} pidió desde el ingreso cambiar su contraseña.` })).toBeVisible();
  await shot(page, '00-usuarios-pedido-de-clave');
  // Nadie genera el enlace de su propia cuenta.
  await expect(
    page.getByRole('row', { name: new RegExp(INES.name) }).getByRole('button', { name: /cambiar la contraseña/ }),
  ).toHaveCount(0);

  await row.getByText('Acciones', { exact: true }).click();
  await row.getByRole('button', { name: `Generar enlace para cambiar la contraseña de ${RAUL.name}` }).click();
  const section = page.getByRole('region', { name: `Enlace para cambiar la contraseña de ${RAUL.name}` });
  await expect(section).toContainText('Sirve una sola vez');
  await expect(section).toContainText('Hasta que lo use, su contraseña actual sigue sirviendo.');
  resetUrl = (await section.locator('code').textContent()) ?? '';
  // Con el enlace generado, el pedido queda atendido.
  await expect(row).not.toContainText('Pidió una contraseña nueva');
  expect(resetUrl).toMatch(/\/cambiar-clave\?token=[A-Za-z0-9_-]{43}$/);
  await shot(page, '01-usuarios-enlace-clave');
});

test('con el enlace elige una contraseña nueva, se cierra la sesión vieja y vuelve a ingresar', async ({ browser }) => {
  // Raúl había dejado la sesión abierta en la computadora del puesto antes de olvidarse la clave.
  const atThePost = await newPage(browser);
  await atThePost.context.request.post('/api/session', {
    data: { email: RAUL.email, password: PASSWORD },
    headers: { origin: new URL(resetUrl).origin },
  });

  const raul = await newPage(browser);
  await raul.page.goto(resetUrl);
  await expect(raul.page.getByRole('heading', { name: 'Elegir una contraseña nueva' })).toBeVisible();
  await raul.page.getByLabel('Contraseña nueva').fill(NEW_PASSWORD);
  await raul.page.getByLabel('Repetí la contraseña').fill('otra cosa distinta');
  await raul.page.getByRole('button', { name: 'Guardar la contraseña nueva' }).click();
  await expect(raul.page.locator('p[role=alert]')).toHaveText('Las dos contraseñas no coinciden.');
  await raul.page.getByLabel('Repetí la contraseña').fill(NEW_PASSWORD);
  await shot(raul.page, '02-cambiar-clave');
  await raul.page.getByRole('button', { name: 'Guardar la contraseña nueva' }).click();

  await expect(raul.page.getByRole('heading', { name: 'Contraseña cambiada' })).toBeVisible();
  await expect(raul.page.getByText(RAUL.email)).toBeVisible();
  await expect(raul.page.getByText('Se cerraron las sesiones que tenías abiertas.')).toBeVisible();
  await shot(raul.page, '03-clave-cambiada');

  // El freno por intentos fallidos se levantó: entra en el acto con la nueva.
  await raul.page.getByRole('link', { name: 'Ingresar' }).click();
  await login(raul.page, RAUL.email, NEW_PASSWORD);
  await expect(raul.page.getByRole('heading', { name: 'Puesto de guardia' })).toBeVisible();
  await raul.context.close();

  // La sesión vieja del puesto ya no sirve.
  await atThePost.page.goto('/');
  await expect(atThePost.page).toHaveURL(/\/ingresar$/);
  await atThePost.context.close();
});

test('el mismo enlace no sirve dos veces', async ({ browser }) => {
  const other = await newPage(browser);
  await other.page.goto(resetUrl);
  await other.page.getByLabel('Contraseña nueva').fill('una tercera frase larga');
  await other.page.getByLabel('Repetí la contraseña').fill('una tercera frase larga');
  await other.page.getByRole('button', { name: 'Guardar la contraseña nueva' }).click();
  await expect(other.page.locator('p[role=alert]')).toHaveText(
    'El enlace no es válido o ya venció. Pedí uno nuevo a la administración.',
  );
  await other.context.close();
});

test('una dirección sin el enlace completo lo explica', async ({ page }) => {
  await page.goto('/cambiar-clave');
  await expect(page.getByRole('heading', { name: 'Enlace incompleto' })).toBeVisible();
});

test('a una propietaria con portal se le genera el enlace desde la ficha de la UF', async ({ browser }) => {
  const { page } = ines;
  await nav(page).getByRole('link', { name: 'Padrón' }).click();
  await page.getByRole('link', { name: '3', exact: true }).click();
  const row = page.getByRole('row', { name: new RegExp(OLGA.name) });
  await expect(row).toContainText('Con acceso');
  await row.getByRole('button', { name: `Generar enlace para cambiar la contraseña de ${OLGA.name}` }).click();
  const section = page.getByRole('region', { name: `Enlace para cambiar la contraseña de ${OLGA.name}` });
  const url = (await section.locator('code').textContent()) ?? '';
  await shot(page, '04-lote-enlace-clave');

  const olga = await newPage(browser);
  await olga.page.setViewportSize(PHONE);
  await olga.page.goto(url);
  await olga.page.getByLabel('Contraseña nueva').fill(NEW_PASSWORD);
  await olga.page.getByLabel('Repetí la contraseña').fill(NEW_PASSWORD);
  const overflow = await olga.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(olga.page, '05-telefono-cambiar-clave');
  await olga.page.getByRole('button', { name: 'Guardar la contraseña nueva' }).click();
  await expect(olga.page.getByRole('heading', { name: 'Contraseña cambiada' })).toBeVisible();
  await olga.page.getByRole('link', { name: 'Ingresar' }).click();
  await login(olga.page, OLGA.email, NEW_PASSWORD);
  await fromHome(olga.page, 'Invitaciones');
  await olga.context.close();
});
