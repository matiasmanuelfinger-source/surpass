import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Acompañantes que llegan sin invitación propia: la guardia los carga en la ficha del ingreso de
 * quien los trae y cada uno queda con su invitación de un día y su propio ingreso. Hasta los que
 * declaró el vecino no hace falta llamar; para más, la guardia marca quién de la UF los autorizó.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const GUARD = { email: 'lito.puesto.acompanantes@example.com', name: 'Lito Portero' };
const OWNER_EMAIL = 'vera.puesto.acompanantes@example.com';
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

let guard: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown, as = headers) => {
    const res = await api.post(path, { data, headers: as });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };
  const communityId = (await post('/communities', { name: 'Las Acacias con Amigos' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Sur' });
  await post(`${base}/registry/import`, {
    csv: ['uf;nombre;documento;vinculo;telefono', '7;Vera Acacia;28555777;propietario;11 5555-0707'].join('\n'),
  });
  const member = await post(`${base}/members`, { email: GUARD.email, fullName: GUARD.name, role: 'guard' });
  await activate(base, member.userId);
  const persons = await get(`${base}/persons?search=28555777`);
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: OWNER_EMAIL });
  await activate(base, access.userId);
  const vera = { Authorization: `Bearer ${await apiToken(api, { email: OWNER_EMAIL, password: PASSWORD })}` };
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  // Vera invitó a Lucía para hoy, con un acompañante.
  await post(
    `${base}/lots/${lots.find((l) => l.code === '7')!.id}/authorizations`,
    { kind: 'single', guestName: 'Lucía Con Amigos', date: today(), companions: 1 },
    vera,
  );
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

const expected = (page: Page) => page.getByRole('region', { name: /Esperados hoy/ });
const inside = (page: Page) => page.getByRole('region', { name: /Adentro ahora/ });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  guard = await session(browser, GUARD.email);
});

test.afterAll(async () => {
  await guard?.context.close();
});

test('llega con dos acompañantes y la invitación decía uno: la guardia les genera la suya a los dos', async () => {
  const { page } = guard;
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Puesto de guardia' }).click();
  await page.getByRole('button', { name: 'Tomar Garita Sur' }).click();
  const item = expected(page).getByRole('listitem').filter({ hasText: 'Lucía Con Amigos' });
  await item.getByRole('button', { name: 'Registrar ingreso de Lucía Con Amigos' }).click();
  await expect(page.getByRole('heading', { name: 'Ingreso de Lucía Con Amigos' })).toBeVisible();
  await page.getByLabel('Documento', { exact: true }).fill('30111222');

  const companions = page.getByRole('group', { name: 'Acompañantes sin invitación' });
  await expect(companions).toContainText('La invitación es para 1 acompañante.');
  await companions.getByRole('button', { name: 'Sumar un acompañante' }).click();
  await companions.getByRole('group', { name: 'Acompañante 1' }).getByLabel('Nombre y apellido').fill('Mateo Amigo');
  await companions.getByRole('group', { name: 'Acompañante 1' }).getByLabel('Documento').fill('31222333');
  // Con uno no hace falta llamar a la UF.
  await expect(companions.getByLabel('Quién de la UF autorizó a los que no estaban en la invitación')).toHaveCount(0);

  await companions.getByRole('button', { name: 'Sumar un acompañante' }).click();
  await companions.getByRole('group', { name: 'Acompañante 2' }).getByLabel('Nombre y apellido').fill('Sofía Sorpresa');
  await companions.getByRole('group', { name: 'Acompañante 2' }).getByLabel('Documento').fill('32333444');
  // El segundo no estaba en la invitación: la guardia llama a la UF y marca quién autorizó.
  const who = companions.getByLabel('Quién de la UF autorizó a los que no estaban en la invitación');
  await expect(who).toBeVisible();
  // Sin marcarlo, el navegador no deja registrar.
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  expect(await who.evaluate((select: HTMLSelectElement) => select.validity.valueMissing)).toBe(true);
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado' })).toHaveCount(0);
  await who.selectOption({ label: 'Vera Acacia · 11 5555-0707' });
  await shot(page, '01-acompanantes-sin-invitacion');

  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(
    page.getByRole('status').filter({
      hasText:
        'Ingreso registrado: Lucía Con Amigos, UF 7. Con invitación generada en la guardia entraron: Mateo Amigo, Sofía Sorpresa.',
    }),
  ).toBeVisible();
  for (const name of ['Lucía Con Amigos', 'Mateo Amigo', 'Sofía Sorpresa']) {
    await expect(inside(page).getByRole('listitem').filter({ hasText: name })).toBeVisible();
  }
  // Cada uno cuenta una vez: los acompañantes no se suman también al ingreso de Lucía.
  await expect(page.getByLabel('Contadores del puesto')).toContainText('Visitas adentro3');
  await shot(page, '02-acompanantes-adentro');
});

test('la vecina ve en el portal las invitaciones que generó la guardia', async ({ browser }) => {
  const vera = await session(browser, OWNER_EMAIL);
  await vera.page.getByRole('link', { name: 'Invitaciones' }).first().click();
  const list = vera.page.getByRole('list').filter({ hasText: 'Mateo Amigo' }).first();
  const mateo = list.getByRole('listitem').filter({ hasText: 'Mateo Amigo' });
  await expect(mateo).toContainText('La generó la guardia para un acompañante de una invitación de Vera Acacia');
  await expect(mateo).not.toContainText('Falta que complete sus datos');
  await vera.context.close();
});
