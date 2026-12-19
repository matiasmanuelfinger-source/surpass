import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Eventos con lista de invitados: la vecina arma su festejo desde el portal con la lista, el
 * puesto la ve en "Eventos de hoy" y deja entrar a cada invitado en un toque; la vecina ve quién
 * llegó, completa la lista y al final lo cancela.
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
const ROSA = { email: 'rosa.eventos@example.com' };
const TEO = { name: 'Teo Guardia', email: 'teo.eventos@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

let rosa: { context: BrowserContext; page: Page };
let teo: { context: BrowserContext; page: Page };

/** Hora de Argentina dentro de `minutes` minutos, como HH:MM. */
const clock = (minutes = 0) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.now() + minutes * 60_000));

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TIME_ZONE });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};
const eventCard = (page: Page) => page.getByRole('article', { name: /^Evento Cumpleaños de Sofi/ });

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
  const communityId = (await post('/communities', { name: 'Los Ceibos de la Fiesta' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Este' });
  await post(`${base}/registry/import`, {
    csv: ['lote;nombre;documento;vinculo', '51;Rosa Anfitriona;26555111;propietario'].join('\n'),
  });
  const member = await post(`${base}/members`, { email: TEO.email, fullName: TEO.name, role: 'guard' });
  await activate(base, member.userId);
  const persons = await (await api.get(`${base}/persons?search=26555111`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: ROSA.email });
  await activate(base, access.userId);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  teo = await session(browser, TEO.email);
  await expect(teo.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await teo.page.getByRole('button', { name: 'Tomar Garita Este' }).click();
  await expect(teo.page.getByRole('heading', { name: 'Garita Este', level: 1 })).toBeVisible();
  rosa = await session(browser, ROSA.email);
  await expect(rosa.page.getByRole('heading', { name: 'Invitaciones', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await rosa?.context.close();
  await teo?.context.close();
});

test('la vecina arma su festejo con la lista de invitados, pegada de a un renglón por persona', async () => {
  const { page } = rosa;
  await nav(page).getByRole('link', { name: 'Eventos' }).click();
  await expect(page.getByRole('heading', { name: 'Eventos', level: 1 })).toBeVisible();
  await expect(page.getByText('No tenés eventos armados para la UF 51')).toBeVisible();

  const form = page.getByRole('form', { name: 'Armar un evento' });
  await form.getByLabel('Qué se festeja').fill('Cumpleaños de Sofi');
  // Empieza ahora y dura tres horas, así el puesto ya deja entrar.
  await form.getByLabel('Desde la hora').fill(clock());
  await form.getByLabel('Hasta la hora').fill(clock(180));
  await form.getByLabel('Invitados').fill('Ana Invitada 30.111.222\nBeto Invitado');
  await form.getByLabel('Indicaciones para la guardia (opcional)').fill('Los autos quedan en la calle');
  await form.getByRole('button', { name: 'Armar el evento' }).click();
  await expect(page.getByRole('status')).toContainText('Listo: Cumpleaños de Sofi');
  await expect(page.getByRole('status')).toContainText('con 2 invitados. La guardia ya tiene la lista.');

  const card = eventCard(page);
  await expect(card).toContainText('La guardia ya deja entrar');
  await expect(card).toContainText('Para la guardia: Los autos quedan en la calle');
  const guests = card.getByRole('table');
  await expect(guests).toContainText('30.111.222');
  await expect(guests.getByRole('row').filter({ hasText: 'Beto Invitado' })).toContainText('Lo anota la guardia');
  const whatsapp = card.getByRole('link', { name: 'Avisar a los invitados por WhatsApp' });
  await expect(whatsapp).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/\?text=Te%20espero%20en%20Cumplea%C3%B1os%20de%20Sofi/,
  );
  await shot(page, 'eventos-01-portal');
});

test('el puesto ve el evento del día y deja entrar a cada invitado en un toque', async () => {
  const { page } = teo;
  await page.reload();
  const today = page.getByRole('region', { name: /Eventos de hoy/ });
  await expect(today).toContainText('Cumpleaños de Sofi');
  await expect(today).toContainText('llegaron 0 de 2');

  await search(page, '30111222');
  const ana = page.getByRole('article', { name: 'Ana Invitada, invitado a Cumpleaños de Sofi' });
  await expect(ana).toContainText('UF 51');
  await expect(ana).toContainText('Los autos quedan en la calle');
  await ana.getByRole('button', { name: 'Registrar ingreso de Ana Invitada al evento' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Ingreso registrado: Ana Invitada, invitado a Cumpleaños de Sofi en la UF 51.' }),
  ).toBeVisible();

  // Beto no tiene DNI en la lista: el guardia anota el que muestra en la puerta.
  await search(page, 'Beto Invitado');
  const beto = page.getByRole('article', { name: 'Beto Invitado, invitado a Cumpleaños de Sofi' });
  await beto.getByLabel('DNI que muestra Beto Invitado').fill('31.222.333');
  await shot(page, 'eventos-02-puesto');
  await beto.getByRole('button', { name: 'Registrar ingreso de Beto Invitado al evento' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Beto Invitado' })).toBeVisible();

  await expect(today).toContainText('llegaron 2 de 2');
  await expect(page.getByRole('region', { name: /Adentro ahora/ }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('region', { name: /Adentro ahora/ })).toContainText('Beto Invitado');
});

test('la vecina ve quién llegó, suma y quita invitados, y al final cancela', async () => {
  const { page } = rosa;
  await page.reload();
  const card = eventCard(page);
  await expect(card.getByRole('row').filter({ hasText: 'Ana Invitada' })).toContainText('A las');
  await expect(card.getByRole('table')).toContainText('2 ya llegaron');

  const add = card.getByRole('form', { name: /^Sumar invitados a Cumpleaños de Sofi/ });
  await add.getByLabel('Sumar invitados').fill('Caro Sumada, DNI 32.444.555');
  await add.getByRole('button', { name: 'Sumar a la lista' }).click();
  await expect(page.getByRole('status')).toContainText('Caro Sumada quedó en la lista de Cumpleaños de Sofi.');
  await expect(card.getByRole('table')).toContainText('32.444.555');

  await card.getByRole('button', { name: 'Quitar a Caro Sumada' }).click();
  await card.getByRole('button', { name: 'Sí, quitar a Caro Sumada' }).click();
  await expect(page.getByRole('status')).toContainText('Caro Sumada ya no está en la lista de Cumpleaños de Sofi.');
  await expect(card.getByRole('table')).not.toContainText('Caro Sumada');

  await card.getByRole('button', { name: 'Cancelar el evento' }).click();
  await card.getByRole('button', { name: 'Sí, cancelar el evento' }).click();
  await expect(page.getByRole('status')).toContainText('Cancelaste Cumpleaños de Sofi.');
  await expect(eventCard(page)).toContainText('Cancelado');
  await expect(eventCard(page).getByRole('button', { name: 'Cancelar el evento' })).toHaveCount(0);
  await shot(page, 'eventos-03-cancelado');
});

test('con el evento cancelado, el puesto ya no lo ofrece', async () => {
  const { page } = teo;
  await page.reload();
  await expect(page.getByRole('region', { name: /Eventos de hoy/ })).toHaveCount(0);
  await search(page, 'Caro Sumada');
  await expect(page.getByText('No hay nadie en el padrón ni adentro que coincida')).toBeVisible();
});
