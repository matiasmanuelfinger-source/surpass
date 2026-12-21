import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Grupo familiar de la UF desde el portal: la titular carga a su familia y a su empleada, le da
 * portal a su hijo y le manda el enlace por WhatsApp. La administración suma a su grupo a una
 * conviviente que vino en la planilla, y la titular le corrige los datos. Con la UF alquilada, el grupo lo arma la
 * inquilina y el propietario no figura hasta que termine el contrato.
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
const ANA = { name: 'Ana Administradora', email: 'ana.grupo@example.com' };
const PILAR = { name: 'Pilar Propietaria', email: 'pilar.grupo@example.com' };
const HUGO = { name: 'Hugo Dueño', email: 'hugo.grupo@example.com' };
const IRENE = { name: 'Irene Inquilina', email: 'irene.grupo@example.com' };
const LUCAS = { name: 'Lucas Propietario', email: 'lucas.grupo@example.com' };

let pilar: { context: BrowserContext; page: Page };
let activationUrl = '';

async function session(browser: Browser, email: string, heading: string) {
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
  await fromHome(page, heading);
  return { context, page };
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

  const communityId = (await post('/communities', { name: 'Lomas del Grupo' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo', '5;Pilar Propietaria;26111222;propietario', '5;Clara Conviviente;;conviviente', '6;Hugo Dueño;26333444;propietario'].join(
      '\n',
    ),
  });
  const admin = await post(`${base}/members`, { email: ANA.email, fullName: ANA.name, role: 'community_admin' });
  await activate(base, admin.userId);
  for (const [who, document] of [
    [PILAR, '26111222'],
    [HUGO, '26333444'],
  ] as const) {
    const person = (await get(`${base}/persons?search=${document}`))[0];
    const access = await post(`${base}/members/residents`, { personId: person.id, email: who.email });
    await activate(base, access.userId);
  }

  // La UF 6 está alquilada a Irene por seis meses.
  const uf6 = (await get(`${base}/lots`)).find((l: { code: string }) => l.code === '6');
  const irene = await post(`${base}/persons`, { fullName: IRENE.name, documentNumber: '27555666' });
  const until = new Date(Date.now() + 180 * 86_400_000).toISOString().slice(0, 10);
  await post(`${base}/lots/${uf6.id}/residents`, { personId: irene.id, kind: 'tenant', validUntil: until });
  const access = await post(`${base}/members/residents`, { personId: irene.id, email: IRENE.email });
  await activate(base, access.userId);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  pilar = await session(browser, PILAR.email, 'Invitaciones');
});

test.afterAll(async () => {
  await pilar.context.close();
});

test('la titular suma a su hijo y a su empleada desde el portal', async () => {
  const { page } = pilar;
  await nav(page).getByRole('link', { name: 'Mi grupo familiar' }).click();
  await expect(page.getByRole('heading', { name: 'Mi grupo familiar', level: 1 })).toBeVisible();
  await expect(page.getByText('Todavía no cargaste a tu familia')).toBeVisible();

  await expect(page.getByRole('radio', { name: 'Familia' })).toBeChecked();
  await page.getByLabel('Nombre y apellido').fill(LUCAS.name);
  await page.getByLabel('Documento').fill('40.111.222');
  await page.getByLabel('Teléfono').fill('11 15 5555-0505');
  await page.getByRole('button', { name: 'Sumar al grupo' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Lucas Propietario ya figura en tu grupo.' })).toBeVisible();
  const family = page.getByRole('list', { name: 'Familia' });
  await expect(family.getByRole('listitem').filter({ hasText: LUCAS.name })).toContainText('DNI 40.111.222');

  await page.getByRole('radio', { name: 'Personal de la casa' }).check();
  await page.getByLabel('Nombre y apellido').fill('Rosa Casera');
  await page.getByRole('button', { name: 'Sumar al grupo' }).click();
  await expect(page.getByRole('list', { name: 'Personal de la casa' }).getByRole('listitem')).toContainText('Rosa Casera');
  await expect(family.getByRole('listitem')).toHaveCount(1);
  await shot(page, 'grupo-01-familia-y-personal');
});

test('alguien que ya está en el padrón del barrio no se carga desde el portal', async () => {
  const { page } = pilar;
  await page.getByRole('radio', { name: 'Familia' }).check();
  await page.getByLabel('Nombre y apellido').fill('Otro Nombre');
  await page.getByLabel('Documento').fill('26333444');
  await page.getByRole('button', { name: 'Sumar al grupo' }).click();
  await expect(page.locator('p[role=alert]')).toHaveText(
    'Esa persona ya figura en el padrón del barrio. Pedile a la administración que la sume a tu UF.',
  );
  await expect(page.getByText('Hugo Dueño')).toHaveCount(0);
});

test('le da portal a su hijo y le manda el enlace por WhatsApp', async () => {
  const { page } = pilar;
  await page.getByRole('button', { name: `Darle acceso al portal a ${LUCAS.name}` }).click();
  await page.getByLabel(`Correo de ${LUCAS.name}`).fill(LUCAS.email);
  await page.getByRole('button', { name: 'Crear su acceso' }).click();

  const section = page.getByRole('region', { name: `Enlace de activación para ${LUCAS.name}` });
  activationUrl = (await section.locator('code').textContent()) ?? '';
  expect(activationUrl).toContain('/activar?token=');
  const href = (await section.getByRole('link', { name: `Enviar por WhatsApp a ${LUCAS.name}` }).getAttribute('href')) ?? '';
  const whatsapp = new URL(href);
  expect(whatsapp.pathname).toBe('/5491155550505');
  expect(whatsapp.searchParams.get('text')).toContain(activationUrl);
  await expect(page.getByRole('list', { name: 'Familia' }).getByRole('listitem')).toContainText('Sin activar');
  await shot(page, 'grupo-02-enlace-para-el-hijo');
});

test('el hijo activa su cuenta y entra al portal de la UF', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  const page = await context.newPage();
  await page.goto(activationUrl);
  await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repetí la contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Activar la cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Cuenta activada' })).toBeVisible();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(LUCAS.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, LUCAS.email);
  await fromHome(page, 'Invitaciones');
  await expect(page.getByText('UF 5.')).toBeVisible();
  // Un conviviente no arma el grupo.
  await expect(nav(page).getByRole('link', { name: 'Mi grupo familiar' })).toHaveCount(0);
  await context.close();

  await pilar.page.reload();
  await expect(pilar.page.getByRole('list', { name: 'Familia' }).getByRole('listitem')).toContainText('Con portal');
});

test('la administración ve el grupo en la ficha de la UF', async ({ browser }) => {
  const ana = await session(browser, ANA.email, 'Padrón');
  await ana.page.getByRole('link', { name: '5', exact: true }).click();
  await expect(ana.page.getByRole('row', { name: new RegExp(LUCAS.name) })).toContainText('Grupo de Pilar Propietaria');
  await expect(ana.page.getByRole('row', { name: /Rosa Casera/ })).toContainText('Empleado');
  await ana.context.close();
});

test('la administración suma a su grupo a una conviviente que vino en la planilla', async ({ browser }) => {
  const ana = await session(browser, ANA.email, 'Padrón');
  await ana.page.getByRole('link', { name: '5', exact: true }).click();
  const clara = ana.page.getByRole('row', { name: /Clara Conviviente/ });
  await expect(clara).not.toContainText('Grupo de');
  await clara.getByRole('button', { name: 'Corregir datos' }).click();
  const form = ana.page.getByRole('form', { name: 'Corregir los datos de Clara Conviviente' });
  await form.getByLabel('Grupo familiar').selectOption({ label: 'De Pilar Propietaria (propietario)' });
  await shot(ana.page, 'grupo-03-la-administracion-suma-al-grupo');
  await form.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(form).toHaveCount(0);
  await expect(ana.page.getByRole('row', { name: /Clara Conviviente/ })).toContainText('Grupo de Pilar Propietaria');
  await ana.context.close();
});

test('la titular corrige los datos de alguien de su grupo', async () => {
  const { page } = pilar;
  await page.reload();
  const clara = page.getByRole('list', { name: 'Familia' }).getByRole('listitem').filter({ hasText: 'Clara Conviviente' });
  await expect(clara).toContainText('Sin documento');
  await clara.getByRole('button', { name: 'Corregir los datos de Clara Conviviente' }).click();
  const form = page.getByRole('form', { name: 'Corregir los datos de Clara Conviviente' });
  await form.getByLabel('Nombre y apellido').fill('Clara Propietaria');
  await form.getByLabel('Documento').fill('41222333');
  await form.getByLabel('Teléfono').fill('11 15 4444-0404');
  await shot(page, 'grupo-04-la-titular-corrige-datos');
  await form.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(form).toHaveCount(0);
  const fixed = page.getByRole('list', { name: 'Familia' }).getByRole('listitem').filter({ hasText: 'Clara Propietaria' });
  await expect(fixed).toContainText('DNI 41.222.333');

  // Un documento ya cargado lo corrige la administración.
  await fixed.getByRole('button', { name: 'Corregir los datos de Clara Propietaria' }).click();
  await expect(page.getByRole('form', { name: 'Corregir los datos de Clara Propietaria' }).getByLabel('Documento')).toHaveAttribute(
    'readonly',
    '',
  );
  await page.getByRole('form', { name: 'Corregir los datos de Clara Propietaria' }).getByRole('button', { name: 'Cancelar' }).click();
});

test('la titular habilita a su hijo a crear autorizaciones permanentes', async ({ browser }) => {
  const { page } = pilar;
  const lucas = () => page.getByRole('list', { name: 'Familia' }).getByRole('listitem').filter({ hasText: LUCAS.name });
  await lucas().getByRole('button', { name: `Habilitar a ${LUCAS.name} a crear permanentes` }).click();
  await expect(lucas()).toContainText('Crea permanentes');
  await shot(page, 'grupo-05-habilita-permanentes');

  const hijo = await session(browser, LUCAS.email, 'Invitaciones');
  await expect(hijo.page.getByRole('radio', { name: 'Permanente' })).toBeVisible();
  await hijo.context.close();

  await lucas().getByRole('button', { name: `Quitarle las permanentes a ${LUCAS.name}` }).click();
  await expect(lucas()).not.toContainText('Crea permanentes');
});

test('la titular quita a alguien de su grupo', async () => {
  const { page } = pilar;
  const rosa = page.getByRole('list', { name: 'Personal de la casa' }).getByRole('listitem').filter({ hasText: 'Rosa Casera' });
  await rosa.getByRole('button', { name: 'Quitar del grupo' }).click();
  await rosa.getByRole('button', { name: 'Sí, quitar a Rosa Casera' }).click();
  await expect(page.getByText('No cargaste personal de la casa')).toBeVisible();
});

test('con la UF alquilada, arma el grupo la inquilina y el propietario no figura', async ({ browser }) => {
  const hugo = await session(browser, HUGO.email, 'Invitaciones');
  await expect(hugo.page.getByText('Tu cuenta no está unida a una UF vigente')).toBeVisible();
  await nav(hugo.page).getByRole('link', { name: 'Mi grupo familiar' }).click();
  await expect(hugo.page.getByText('Hoy no figurás como titular de una UF')).toBeVisible();
  await hugo.context.close();

  const irene = await session(browser, IRENE.email, 'Invitaciones');
  await nav(irene.page).getByRole('link', { name: 'Mi grupo familiar' }).click();
  await expect(irene.page.getByText('Tu grupo figura mientras dure tu contrato de alquiler.')).toBeVisible();
  await irene.page.getByLabel('Nombre y apellido').fill('Iván Inquilino');
  await irene.page.getByRole('button', { name: 'Sumar al grupo' }).click();
  await expect(irene.page.getByRole('list', { name: 'Familia' }).getByRole('listitem')).toContainText('Iván Inquilino');
  await shot(irene.page, 'grupo-03-inquilina');
  await irene.context.close();

  const ana = await session(browser, ANA.email, 'Padrón');
  await ana.page.getByRole('link', { name: '6', exact: true }).click();
  await expect(ana.page.getByRole('row', { name: /Hugo Dueño/ })).toContainText('No figura: la UF está alquilada');
  await expect(ana.page.getByRole('row', { name: /Iván Inquilino/ })).toContainText('Grupo de Irene Inquilina');
  await shot(ana.page, 'grupo-04-ficha-uf-alquilada');
  await ana.context.close();
});
