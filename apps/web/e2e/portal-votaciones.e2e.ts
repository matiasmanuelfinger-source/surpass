import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Votaciones: la administradora publica una votación por UF con tres opciones. La propietaria de
 * la UF 7 y el de la UF 8 votan desde el portal sin ver el resultado; la administradora ve el
 * conteo en vivo y la cierra antes. Al cerrar, los vecinos ven el resultado con la ganadora.
 * Después publica una votación por coeficiente de expensas con quórum: gana la opción con más
 * coeficiente aunque empaten en UF, y el acta sale para imprimir. También una por superficie: la
 * administradora carga los m² de cada UF en el padrón y cada voto cuenta esos m². La guardia no ve
 * votaciones.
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
let communityId = '';
const lotIds: Record<string, string> = {};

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
  communityId = (await post('/communities', { name: 'Los Robles de la Asamblea' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 1' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '7;Pía Propietaria;29888111;propietario',
      '8;Omar Ocho;29888222;propietario',
      '9;Nora Nueve;29888333;propietario',
    ].join('\n'),
  });
  // Coeficientes de expensas: 60, 15 y 25 (suman 100).
  const lots = (await (await api.get(`${base}/lots`, { headers })).json()) as { id: string; code: string }[];
  const share: Record<string, number> = { '7': 60, '8': 15, '9': 25 };
  for (const l of lots) lotIds[l.code] = l.id;
  await post(`${base}/fees/shares`, {
    shares: lots.map((l) => ({ lotId: l.id, share: share[l.code] ?? null })),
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
  await fromHome(ada.page, 'Padrón');
  pia = await session(browser, PIA.email);
  await fromHome(pia.page, 'Invitaciones');
  omar = await session(browser, OMAR.email);
  await fromHome(omar.page, 'Invitaciones');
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
  await expect(results(page)).toContainText('Votaron 0 UF de 3 habilitadas hasta ahora');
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
  await expect(results(page)).toContainText('Votaron 2 UF de 3 habilitadas hasta ahora');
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
  await expect(results(page)).toContainText('Votaron 2 UF de 3 habilitadas.');
  const winner = results(page).getByRole('listitem').filter({ hasText: 'Ganó' });
  await expect(winner).toHaveCount(1);
  await expect(winner).toContainText('Sí');
  await expect(winner).toContainText('2 votos (100 %)');
  await expect(card(page).getByRole('button', { name: 'Votar' })).toHaveCount(0);
  await shot(page, '04-resultado-en-el-portal');
});

const WEIGHTED = '¿Cambiamos la empresa de seguridad?';
const weighted = (page: Page) => page.getByRole('article', { name: WEIGHTED });

test('la administradora publica una votación por coeficiente con quórum', async () => {
  const { page } = ada;
  const form = page.getByRole('form', { name: 'Publicar una votación' });
  await form.getByLabel('Pregunta').fill(WEIGHTED);
  await form.getByRole('radio', { name: 'Por coeficiente de expensas de la UF' }).check();
  await form.getByLabel('Quórum en % (opcional)').fill('70');
  await shot(page, '05-publicar-por-coeficiente');
  await form.getByRole('button', { name: 'Publicar la votación' }).click();
  await expect(form.getByRole('status')).toContainText(`Publicaste «${WEIGHTED}»`);
  await expect(weighted(page)).toContainText('Por coeficiente de expensas de la UF');
  await expect(weighted(page)).toContainText('70 % del coeficiente');
  await expect(weighted(page).getByRole('note')).toHaveText('Todavía no se llegó al quórum.');

  // En una encuesta no hay coeficiente ni quórum.
  await form.getByRole('radio', { name: 'Encuesta: vota cada residente' }).check();
  await expect(form.getByLabel('Quórum en % (opcional)')).toHaveCount(0);
});

test('cada vecino vota y su voto cuenta el coeficiente de su UF', async () => {
  for (const [who, option, uf] of [
    [pia, 'No', '7'],
    [omar, 'Sí', '8'],
  ] as const) {
    const { page } = who;
    await page.reload();
    const poll = weighted(page);
    await expect(poll).toContainText(`Votás por la UF ${uf}: tu voto cuenta el coeficiente de expensas de la UF.`);
    await poll.getByRole('radio', { name: option, exact: true }).check();
    await poll.getByRole('button', { name: 'Votar' }).click();
    await expect(poll.getByRole('status')).toContainText(`Votaste por la UF ${uf}.`);
  }
});

test('gana la opción con más coeficiente, con quórum, y el acta sale para imprimir', async () => {
  const { page } = ada;
  await page.reload();
  const poll = weighted(page);
  await expect(poll).toContainText('Votaron 2 UF de 3 habilitadas, 75 de 100 de coeficiente hasta ahora');
  await expect(poll.getByRole('note')).toHaveText('Se llegó al quórum.');
  await poll.getByRole('button', { name: 'Cerrar ahora' }).click();
  await poll.getByRole('button', { name: 'Sí, cerrar la votación' }).click();
  const winner = weighted(page).getByRole('listitem').filter({ hasText: 'Ganó' });
  await expect(winner).toContainText('No');
  await expect(winner).toContainText('1 voto · 60 de coeficiente (80 %)');
  await shot(page, '06-resultado-por-coeficiente');

  await weighted(page).getByRole('link', { name: 'Acta para imprimir' }).click();
  await expect(page.getByRole('heading', { name: 'Acta de la votación', level: 1 })).toBeVisible();
  const acta = page.getByRole('article', { name: 'Acta' });
  await expect(acta).toContainText(`Acta de votación: ${WEIGHTED}`);
  await expect(acta).toContainText('Los Robles de la Asamblea');
  await expect(acta).toContainText('3, con 100 de coeficiente');
  await expect(acta).toContainText('70 %');
  await expect(acta).toContainText('Se llegó al quórum.');
  await expect(acta).toContainText('Ganó «No».');
  await expect(acta.getByRole('region', { name: 'UF que votaron' })).toContainText('UF 7, UF 8');
  await expect(page.getByRole('button', { name: 'Imprimir' })).toBeVisible();
  await shot(page, '07-acta');
});

const SPECIAL = '¿Cambiamos el reglamento de convivencia?';
const special = (page: Page) => page.getByRole('article', { name: SPECIAL });

test('con dos tercios de todas las UF, si no votan las suficientes no gana nadie', async () => {
  const { page } = ada;
  await page.goBack();
  const form = page.getByRole('form', { name: 'Publicar una votación' });
  await form.getByLabel('Pregunta').fill(SPECIAL);
  await form.getByLabel('Mayoría para ganar').selectOption({ label: 'Dos tercios' });
  await form.getByLabel('Contada sobre').selectOption({ label: 'todas las UF habilitadas' });
  await shot(page, '08-publicar-con-dos-tercios');
  await form.getByRole('button', { name: 'Publicar la votación' }).click();
  await expect(form.getByRole('status')).toContainText(`Publicaste «${SPECIAL}»`);
  await expect(special(page)).toContainText('Dos tercios de todas las UF habilitadas');

  await pia.page.reload();
  await special(pia.page).getByRole('radio', { name: 'Sí', exact: true }).check();
  await special(pia.page).getByRole('button', { name: 'Votar' }).click();
  await expect(special(pia.page).getByRole('status')).toContainText('Votaste por la UF 7.');

  await page.reload();
  await special(page).getByRole('button', { name: 'Cerrar ahora' }).click();
  await special(page).getByRole('button', { name: 'Sí, cerrar la votación' }).click();
  await expect(special(page).getByRole('note')).toHaveText(
    'Ninguna opción juntó dos tercios de todas las UF habilitadas: no gana ninguna.',
  );
  await expect(special(page).getByText('Ganó', { exact: true })).toHaveCount(0);
  await shot(page, '09-sin-dos-tercios');
});

const DOUBLE = '¿Hacemos la cancha de pádel?';
const double = (page: Page) => page.getByRole('article', { name: DOUBLE });

test('con doble exigencia, si por UF y por coeficiente no gana la misma, no gana nadie', async () => {
  const { page } = ada;
  await page.reload();
  const form = page.getByRole('form', { name: 'Publicar una votación' });
  await form.getByLabel('Pregunta').fill(DOUBLE);
  await form.getByRole('radio', { name: 'Por UF y por coeficiente a la vez (doble exigencia)' }).check();
  await form.getByRole('button', { name: 'Publicar la votación' }).click();
  await expect(form.getByRole('status')).toContainText(`Publicaste «${DOUBLE}»`);
  await expect(double(page)).toContainText('Por UF y por coeficiente a la vez (doble exigencia)');

  for (const [who, option] of [
    [pia, 'Sí'],
    [omar, 'No'],
  ] as const) {
    await who.page.reload();
    const poll = double(who.page);
    await expect(poll).toContainText('se cuenta por UF y por coeficiente de expensas');
    await poll.getByRole('radio', { name: option, exact: true }).check();
    await poll.getByRole('button', { name: 'Votar' }).click();
    await expect(poll.getByRole('status')).toContainText('Votaste por la UF');
  }

  // Por coeficiente gana «Sí» (60 a 15), pero por UF empatan 1 a 1.
  await page.reload();
  await double(page).getByRole('button', { name: 'Cerrar ahora' }).click();
  await double(page).getByRole('button', { name: 'Sí, cerrar la votación' }).click();
  await expect(double(page).getByRole('note')).toHaveText('Por UF y por coeficiente no ganó la misma opción: no gana ninguna.');
  await expect(double(page).getByRole('listitem').filter({ hasText: 'Sí' })).toContainText(
    '1 voto (50 %) · 60 de coeficiente (80 %)',
  );
  await expect(double(page).getByText('Ganó', { exact: true })).toHaveCount(0);
  await shot(page, '10-doble-exigencia');
});

const AREA = '¿Ampliamos el club house?';
const byArea = (page: Page) => page.getByRole('article', { name: AREA });

test('carga los m² de cada UF en el padrón y una votación por superficie cuenta esos m²', async () => {
  const { page } = ada;
  for (const [uf, area] of [
    ['7', '800'],
    ['8', '1.200'],
  ] as const) {
    await page.goto(`/b/${communityId}/padron/lotes/${lotIds[uf]}`);
    const data = page.getByRole('form', { name: 'Datos de la UF' });
    await data.getByLabel('Superficie en m²').fill(area);
    await data.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(data.getByRole('status')).toHaveText('Cambios guardados');
    await expect(page.getByText(`${area} m²`, { exact: true })).toBeVisible();
  }
  await shot(page, '11-superficie-de-la-uf');

  await openPolls(page);
  const form = page.getByRole('form', { name: 'Publicar una votación' });
  await form.getByLabel('Pregunta').fill(AREA);
  await form.getByRole('radio', { name: 'Por superficie de la UF (m²)' }).check();
  await form.getByRole('button', { name: 'Publicar la votación' }).click();
  await expect(form.getByRole('status')).toContainText(`Publicaste «${AREA}»`);
  await expect(byArea(page)).toContainText('Por superficie de la UF (m²)');

  for (const [who, option, uf] of [
    [pia, 'Sí', '7'],
    [omar, 'No', '8'],
  ] as const) {
    await who.page.reload();
    const poll = byArea(who.page);
    await expect(poll).toContainText(`Votás por la UF ${uf}: tu voto cuenta la superficie de la UF, en m².`);
    await poll.getByRole('radio', { name: option, exact: true }).check();
    await poll.getByRole('button', { name: 'Votar' }).click();
    await expect(poll.getByRole('status')).toContainText(`Votaste por la UF ${uf}.`);
  }

  await page.reload();
  await expect(byArea(page)).toContainText('Votaron 2 UF de 3 habilitadas, 2.000 de 2.000 m² hasta ahora');
  await byArea(page).getByRole('button', { name: 'Cerrar ahora' }).click();
  await byArea(page).getByRole('button', { name: 'Sí, cerrar la votación' }).click();
  const winner = byArea(page).getByRole('listitem').filter({ hasText: 'Ganó' });
  await expect(winner).toContainText('No');
  await expect(winner).toContainText('1 voto · 1.200 m² (60 %)');
  await shot(page, '12-resultado-por-superficie');
});

test('los vecinos no tienen acta', async () => {
  await pia.page.reload();
  await expect(weighted(pia.page).getByRole('link', { name: 'Acta para imprimir' })).toHaveCount(0);
});

test('la guardia no ve votaciones', async () => {
  await expect(nav(gus.page).getByRole('link', { name: 'Votaciones' })).toHaveCount(0);
});
