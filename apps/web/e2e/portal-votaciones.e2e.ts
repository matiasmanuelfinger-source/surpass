import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Votaciones: la administradora publica una votación por UF con tres opciones. La propietaria de
 * la UF 7 y el de la UF 8 votan desde el portal sin ver el resultado; la administradora ve el
 * conteo en vivo y la cierra antes. Al cerrar, los vecinos ven el resultado con la ganadora.
 * La guardia no ve votaciones.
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
const PIA = { email: 'pia.votaciones@example.com' };
const OMAR = { email: 'omar.votaciones@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.votaciones@example.com', role: 'community_admin' };
const GUS = { name: 'Gus Guardia', email: 'gus.votaciones@example.com', role: 'guard' };
const QUESTION = '¿Techamos la pileta del club house?';

type Session = { context: BrowserContext; page: Page };
let pia: Session;
let omar: Session;
let ada: Session;
let gus: Session;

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
  const communityId = (await post('/communities', { name: 'Los Robles de la Asamblea' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 1' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '7;Pía Propietaria;29888111;propietario',
      '8;Omar Ocho;29888222;propietario',
    ].join('\n'),
  });
  for (const who of [ADA, GUS]) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role: who.role });
    await activate(base, member.userId);
  }
  for (const [dni, who] of [
    ['29888111', PIA],
    ['29888222', OMAR],
  ] as const) {
    const persons = await (await api.get(`${base}/persons?search=${dni}`, { headers })).json();
    const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: who.email });
    await activate(base, access.userId);
  }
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
const card = (page: Page) => page.getByRole('article', { name: QUESTION });
const results = (page: Page) => card(page).getByRole('region', { name: 'Resultado' });

async function openPolls(page: Page) {
  await nav(page).getByRole('link', { name: 'Votaciones' }).click();
  await expect(page.getByRole('heading', { name: 'Votaciones', level: 1 })).toBeVisible();
}

async function vote(page: Page, option: string, uf: string) {
  await openPolls(page);
  const poll = card(page);
  await expect(poll).toContainText('Abierta');
  await expect(poll).toContainText(`Votás por la UF ${uf}`);
  // Mientras está abierta, el vecino no ve cómo viene.
  await expect(results(page)).toHaveCount(0);
  await poll.getByRole('radio', { name: option, exact: true }).check();
  await poll.getByRole('button', { name: 'Votar' }).click();
  await expect(poll.getByRole('status')).toContainText(`Votaste por la UF ${uf}. El resultado se ve al cerrar`);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  ada = await session(browser, ADA.email);
  await expect(ada.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  pia = await session(browser, PIA.email);
  await expect(pia.page.getByRole('heading', { name: 'Invitaciones', level: 1 })).toBeVisible();
  omar = await session(browser, OMAR.email);
  await expect(omar.page.getByRole('heading', { name: 'Invitaciones', level: 1 })).toBeVisible();
  gus = await session(browser, GUS.email);
  await expect(gus.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  for (const who of [ada, pia, omar, gus]) await who?.context.close();
});

test('la administradora publica una votación por UF', async () => {
  const { page } = ada;
  await openPolls(page);
  await expect(page.getByText('No hay votaciones abiertas')).toBeVisible();
  const form = page.getByRole('form', { name: 'Publicar una votación' });
  await form.getByLabel('Pregunta').fill(QUESTION);
  await form
    .getByLabel('Detalle (opcional)')
    .fill('El presupuesto está en la administración: $ 12.000.000 en tres cuotas.');
  await expect(form.getByRole('radio', { name: 'Votación: un voto por UF' })).toBeChecked();
  await expect(form.getByLabel('Opción 1')).toHaveValue('Sí');
  await expect(form.getByLabel('Opción 2')).toHaveValue('No');
  await form.getByRole('button', { name: 'Sumar una opción' }).click();
  await form.getByLabel('Opción 3').fill('Sí, pero el año que viene');
  await shot(page, '01-publicar-votacion');
  await form.getByRole('button', { name: 'Publicar la votación' }).click();
  await expect(form.getByRole('status')).toContainText(`Publicaste «${QUESTION}»`);
  await expect(card(page)).toContainText('Votación: un voto por UF');
  await expect(results(page)).toContainText('Votaron 0 UF hasta ahora');
});

test('dos vecinos votan desde el portal, una vez por UF, sin ver el resultado', async () => {
  await vote(pia.page, 'Sí', '7');
  await pia.page.reload();
  await expect(card(pia.page)).toContainText('La UF 7 ya votó.');
  await expect(card(pia.page).getByRole('button', { name: 'Votar' })).toHaveCount(0);
  await expect(pia.page.getByText('El voto es secreto: nadie ve qué votaste.', { exact: false })).toBeVisible();
  await shot(pia.page, '02-vecina-ya-voto');
  await vote(omar.page, 'Sí', '8');
});

test('la administradora ve el conteo en vivo y la cierra antes', async () => {
  const { page } = ada;
  await page.reload();
  await expect(results(page)).toContainText('Votaron 2 UF hasta ahora');
  await expect(results(page).getByRole('listitem').filter({ hasText: '2 votos' })).toContainText('2 votos (100 %)');
  await shot(page, '03-conteo-en-vivo');
  await card(page).getByRole('button', { name: 'Cerrar ahora' }).click();
  await card(page).getByRole('button', { name: 'Sí, cerrar la votación' }).click();
  await expect(page.getByRole('heading', { name: 'Cerradas' })).toBeVisible();
  await expect(card(page)).toContainText('Cerrada');
  await expect(card(page)).toContainText('Ada Administradora');
  await expect(page.getByText('No hay votaciones abiertas')).toBeVisible();
});

test('al cerrar, la vecina ve el resultado con la ganadora', async () => {
  const { page } = pia;
  await page.reload();
  await expect(card(page)).toContainText('Cerrada');
  await expect(results(page)).toContainText('Votaron 2 UF.');
  const winner = results(page).getByRole('listitem').filter({ hasText: 'Ganó' });
  await expect(winner).toHaveCount(1);
  await expect(winner).toContainText('Sí');
  await expect(winner).toContainText('2 votos (100 %)');
  await expect(card(page).getByRole('button', { name: 'Votar' })).toHaveCount(0);
  await shot(page, '04-resultado-en-el-portal');
});

test('la guardia no ve votaciones', async () => {
  await expect(nav(gus.page).getByRole('link', { name: 'Votaciones' })).toHaveCount(0);
});
