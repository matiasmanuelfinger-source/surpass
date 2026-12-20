import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Mandar por WhatsApp sin ninguna API: los botones abren el WhatsApp de quien los toca con el
 * mensaje escrito y, si el teléfono está cargado, el chat de esa persona. Lo que se prueba es que
 * el enlace lleve el número y el mensaje correctos; WhatsApp no se abre en la prueba.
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
const LIA = { name: 'Lía Administradora', email: 'lia.whatsapp@example.com' };
const NICO = { name: 'Nico Guardia', email: 'nico.whatsapp@example.com' };
const VERA = { name: 'Vera Propietaria', email: 'vera.whatsapp@example.com' };

let lia: { context: BrowserContext; page: Page };
let communityId = '';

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
const whatsappText = async (link: ReturnType<Page['getByRole']>) => {
  const href = (await link.getAttribute('href')) ?? '';
  const url = new URL(href);
  return { host: url.host, number: url.pathname.slice(1), text: url.searchParams.get('text') ?? '' };
};

async function seed(api: APIRequestContext) {
  const tokenOf = async (credentials: { email: string; password: string }) =>
    (await apiToken(api, credentials));
  const headers = { Authorization: `Bearer ${await tokenOf(SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };

  communityId = (await post('/communities', { name: 'Villa del Mensaje' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono',
      '8;Vera Propietaria;24111222;propietario;011 15 5555-0808',
      '9;Teo Sinportal;25333444;propietario;11 5555-0909',
    ].join('\n'),
  });
  for (const [who, role] of [
    [LIA, 'community_admin'],
    [NICO, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const vera = (await get(`${base}/persons?search=24111222`))[0];
  const access = await post(`${base}/members/residents`, { personId: vera.id, email: VERA.email });
  await activate(base, access.userId);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  lia = await session(browser, LIA.email);
  await fromHome(lia.page, 'Padrón');
});

test.afterAll(async () => {
  await lia?.context.close();
});

test('el enlace de activación de un vecino se manda por WhatsApp a su teléfono', async () => {
  const { page } = lia;
  await page.getByRole('link', { name: '9', exact: true }).click();
  const row = page.getByRole('row', { name: /Teo Sinportal/ });
  await row.getByRole('button', { name: 'Dar acceso al portal a Teo Sinportal' }).click();
  await page.getByLabel('Correo de Teo Sinportal').fill('teo.whatsapp@example.com');
  await page.getByRole('button', { name: 'Crear su acceso' }).click();

  const section = page.getByRole('region', { name: 'Enlace de activación' });
  const url = (await section.locator('code').textContent()) ?? '';
  const message = await whatsappText(section.getByRole('link', { name: 'Enviar por WhatsApp a Teo Sinportal' }));
  expect(message.host).toBe('wa.me');
  expect(message.number).toBe('5491155550909');
  expect(message.text).toContain('Hola Teo Sinportal');
  expect(message.text).toContain('Villa del Mensaje');
  expect(message.text).toContain(url);
  await shot(page, 'whatsapp-01-enlace-de-activacion');
});

test('el enlace para cambiar la contraseña de una vecina también', async () => {
  const { page } = lia;
  await nav(page).getByRole('link', { name: 'Padrón' }).click();
  await page.getByRole('link', { name: '8', exact: true }).click();
  await page.getByRole('row', { name: /Vera Propietaria/ }).getByRole('button', { name: /cambiar la contraseña de Vera/ }).click();
  const section = page.getByRole('region', { name: 'Enlace para cambiar la contraseña de Vera Propietaria' });
  const url = (await section.locator('code').textContent()) ?? '';
  const message = await whatsappText(section.getByRole('link', { name: 'Enviar por WhatsApp a Vera Propietaria' }));
  expect(message.number).toBe('5491155550808');
  expect(message.text).toContain('contraseña nueva');
  expect(message.text).toContain(url);
});

test('para el personal sin teléfono cargado, WhatsApp se abre para elegir a quién mandarlo', async () => {
  const { page } = lia;
  await nav(page).getByRole('link', { name: 'Usuarios' }).click();
  await page.getByRole('row', { name: /Nico Guardia/ }).getByText('Acciones', { exact: true }).click();
  await page.getByRole('row', { name: /Nico Guardia/ }).getByRole('button', { name: /cambiar la contraseña de Nico/ }).click();
  const section = page.getByRole('region', { name: 'Enlace para cambiar la contraseña de Nico Guardia' });
  const message = await whatsappText(section.getByRole('link', { name: 'Enviar por WhatsApp a Nico Guardia' }));
  expect(message.number).toBe('');
  expect(message.text).toContain('Hola Nico Guardia');
  expect(message.text).toContain((await section.locator('code').textContent()) ?? 'falta el enlace');
});

test('mientras espera la respuesta, el guardia puede avisarle a la vecina por WhatsApp', async ({ browser }) => {
  const nico = await session(browser, NICO.email);
  await nico.page.getByRole('button', { name: 'Tomar Garita' }).click();
  await expect(nico.page.getByRole('heading', { name: 'Garita', level: 1 })).toBeVisible();

  await nico.page.getByLabel('Quién entra o sale').fill('Pedro Visita');
  await nico.page.getByLabel('Quién entra o sale').press('Enter');
  await nico.page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();
  await nico.page.getByLabel('Nombre y apellido').fill('Pedro Visita');
  await nico.page.getByLabel('UF a la que va').fill('8');
  await nico.page.getByRole('button', { name: 'UF 8', exact: true }).click();
  await nico.page.getByRole('button', { name: 'Consultar a la UF por el portal' }).click();
  await expect(nico.page.getByText('Esperando la respuesta de la UF 8')).toBeVisible();

  const message = await whatsappText(nico.page.getByRole('link', { name: 'Avisarle a Vera Propietaria por WhatsApp' }));
  expect(message.number).toBe('5491155550808');
  expect(message.text).toContain('Pedro Visita');
  expect(message.text).toContain('UF 8');
  expect(message.text).toContain(`/b/${communityId}`);
  await shot(nico.page, 'whatsapp-02-guardia-avisa-por-whatsapp');
  await nico.context.close();
});
