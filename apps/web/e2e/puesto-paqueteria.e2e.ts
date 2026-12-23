import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';
import { barrier } from './pictures';

/**
 * Paquetería: el guardia de turno recibe un paquete para una UF y le avisa a la vecina por
 * WhatsApp; ella lo ve en el portal, pasa a buscarlo y el guardia anota quién lo retiró. Otro
 * paquete se devuelve al correo con motivo. La administración ve el historial.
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
const PAZ = { email: 'paz.paquetes@example.com' };
const LEO = { name: 'Leo Guardia', email: 'leo.paquetes@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.paquetes@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

let paz: { context: BrowserContext; page: Page };
let leo: { context: BrowserContext; page: Page };
let ada: { context: BrowserContext; page: Page };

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
  const communityId = (await post('/communities', { name: 'Los Aromos de los Paquetes' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Norte' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono',
      '71;Paz Destinataria;27555111;propietario;11 5555-7171',
      '72;Quique Sin Teléfono;27555222;propietario;',
    ].join('\n'),
  });
  for (const [who, role] of [
    [LEO, 'guard'],
    [ADA, 'community_admin'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  const persons = await (await api.get(`${base}/persons?search=27555111`, { headers })).json();
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: PAZ.email });
  await activate(base, access.userId);
}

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
const parcelCard = (page: Page, name: string) =>
  page.getByRole('article', { name: new RegExp(`^Paquete para ${name}`) });

async function receive(
  page: Page,
  p: { lot: string; to: string; carrier?: string; what?: string; pieces?: string; photo?: boolean },
) {
  const form = page.getByRole('form', { name: 'Recibir un paquete' });
  if (p.photo) {
    await form.getByLabel('Archivo de la foto').setInputFiles({ name: 'caja.png', mimeType: 'image/png', buffer: barrier() });
    await expect(form.getByAltText('Foto 1 del paquete')).toBeVisible();
  }
  await form.getByLabel('UF').selectOption({ label: p.lot });
  await form.getByLabel('Para quién').fill(p.to);
  if (p.carrier) await form.getByLabel('Empresa (opcional)').fill(p.carrier);
  if (p.what) await form.getByLabel('Qué es (opcional)').fill(p.what);
  if (p.pieces) await form.getByLabel('Bultos').fill(p.pieces);
  await form.getByRole('button', { name: 'Recibir el paquete' }).click();
  await expect(page.getByRole('status')).toContainText(`Recibiste el paquete para ${p.to}, UF ${p.lot}.`);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  leo = await session(browser, LEO.email);
  await expect(leo.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  paz = await session(browser, PAZ.email);
  await fromHome(paz.page, 'Invitaciones');
  ada = await session(browser, ADA.email);
  await fromHome(ada.page, 'Padrón');
});

test.afterAll(async () => {
  await paz?.context.close();
  await leo?.context.close();
  await ada?.context.close();
});

test('sin un puesto tomado, el guardia ve qué espera pero no recibe', async () => {
  const { page } = leo;
  await nav(page).getByRole('link', { name: 'Paquetes' }).click();
  await expect(page.getByRole('heading', { name: 'Paquetes', level: 1 })).toBeVisible();
  await expect(page.getByText('Para recibir o entregar paquetes, primero tomá un puesto')).toBeVisible();
  await expect(page.getByRole('form', { name: 'Recibir un paquete' })).toHaveCount(0);
  await expect(page.getByText('No hay paquetes esperando')).toBeVisible();
});

test('con el turno abierto recibe dos paquetes y avisa a la vecina por WhatsApp', async () => {
  const { page } = leo;
  await nav(page).getByRole('link', { name: 'Puesto de guardia' }).click();
  await page.getByRole('button', { name: 'Tomar Garita Norte' }).click();
  await expect(page.getByRole('heading', { name: 'Garita Norte', level: 1 })).toBeVisible();
  await nav(page).getByRole('link', { name: 'Paquetes' }).click();

  await receive(page, {
    lot: '71',
    to: 'Paz Destinataria',
    carrier: 'Mercado Libre',
    what: 'Caja mediana',
    pieces: '2',
    photo: true,
  });
  await receive(page, { lot: '72', to: 'Quique Sin Teléfono' });

  const pazCard = parcelCard(page, 'Paz Destinataria');
  await expect(pazCard).toContainText('UF 71 · Mercado Libre · 2 bultos · Caja mediana');
  await expect(pazCard).toContainText('en Garita Norte, por Leo Guardia');
  await expect(pazCard.getByAltText('Foto 1 del paquete')).toBeVisible();
  const notify = pazCard.getByRole('link', { name: 'Avisarle a Paz Destinataria por WhatsApp' });
  const href = (await notify.getAttribute('href')) ?? '';
  expect(href.startsWith('https://wa.me/5491155557171?text=')).toBe(true);
  expect(decodeURIComponent(href.split('text=')[1])).toBe(
    'Hola Paz Destinataria, llegó un paquete de Mercado Libre para Paz Destinataria (2 bultos). ' +
      'Está en la guardia de Los Aromos de los Paquetes (Garita Norte): pasá a retirarlo cuando puedas.',
  );
  await expect(parcelCard(page, 'Quique Sin Teléfono')).toContainText(
    'La UF no tiene teléfonos cargados en el padrón.',
  );
  await expect(page.getByRole('heading', { name: 'En la guardia (2)' })).toBeVisible();
  await shot(page, '01-paquetes-en-la-guardia');
});

test('la vecina ve en el portal el paquete que la espera', async () => {
  const { page } = paz;
  await nav(page).getByRole('link', { name: 'Mis paquetes' }).click();
  await expect(page.getByRole('heading', { name: 'Mis paquetes', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Te esperan en la guardia (1)' })).toBeVisible();
  const card = page.getByRole('article', { name: 'Paquete para Paz Destinataria' });
  await expect(card).toContainText('Mercado Libre · 2 bultos · Caja mediana');
  await expect(card).toContainText('Está en Garita Norte, UF 71.');
  await expect(page.getByText('Quique Sin Teléfono')).toHaveCount(0);
  // La foto que sacó la guardia se ve y la sirve la API.
  const photo = card.getByAltText('Foto 1 del paquete');
  await expect(photo).toBeVisible();
  expect(await photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await shot(page, '02-mis-paquetes');
});

test('la vecina autoriza a una amiga a retirarlo y la guardia lo ve', async () => {
  const { page } = paz;
  const card = page.getByRole('article', { name: 'Paquete para Paz Destinataria' });
  await card.getByRole('button', { name: 'Autorizar a alguien a retirarlo' }).click();
  const form = card.getByRole('form', { name: 'Autorizar a retirar el paquete para Paz Destinataria' });
  await form.getByLabel('Nombre y apellido de quien lo retira').fill('Rita Vecina');
  await form.getByLabel('Documento (opcional)').fill('30111222');
  await form.getByRole('button', { name: 'Autorizar' }).click();
  await expect(card.getByRole('status')).toContainText('Listo: la guardia le va a entregar el paquete a Rita Vecina.');
  await expect(card).toContainText('autorizó a Rita Vecina (documento 30111222) a retirarlo.');
  await expect(card.getByRole('button', { name: 'Autorizar a otra persona' })).toBeVisible();
  await shot(page, '03-autorizar-a-retirar');

  await leo.page.reload();
  await expect(parcelCard(leo.page, 'Paz Destinataria')).toContainText(
    'autorizó a Rita Vecina (documento 30111222) a retirarlo.',
  );
});

test('el guardia anota quién lo retira y deja de figurar en la guardia', async () => {
  const { page } = leo;
  const card = parcelCard(page, 'Paz Destinataria');
  await card.getByRole('button', { name: 'Entregar' }).click();
  const form = card.getByRole('form', { name: 'Entregar el paquete para Paz Destinataria' });
  // Viene escrito quién autorizó la vecina.
  await expect(form.getByLabel('Quién lo retira')).toHaveValue('Rita Vecina');
  // Rita firma en la pantalla del puesto.
  const pad = form.getByRole('img', { name: 'Espacio para firmar' });
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(box.x + 20 + i * 25, box.y + box.height / 2 + (i % 2 ? -20 : 20));
  }
  await page.mouse.up();
  await expect(form.getByRole('img', { name: 'Firma dibujada' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Borrar la firma' })).toBeVisible();
  await shot(page, '04-entregar-a-la-autorizada');
  await form.getByRole('button', { name: 'Entregar el paquete' }).click();
  await expect(page.getByRole('status')).toContainText('Entregaste el paquete para Paz Destinataria a Rita Vecina.');
  await expect(parcelCard(page, 'Paz Destinataria')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'En la guardia (1)' })).toBeVisible();

  await paz.page.reload();
  await expect(paz.page.getByText('No tenés paquetes en la guardia')).toBeVisible();
  await expect(paz.page.getByRole('region', { name: 'Últimos 30 días' })).toContainText('lo retiró Rita Vecina');
  await expect(paz.page.getByRole('region', { name: 'Últimos 30 días' })).toContainText('Retirado');
  // La vecina ve la firma de quien lo retiró.
  const signature = paz.page.getByRole('region', { name: 'Últimos 30 días' }).getByRole('link', { name: 'Ver la firma' });
  const href = await signature.getAttribute('href');
  const res = await paz.page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('image/jpeg');
});

test('un paquete se devuelve al remitente con motivo', async () => {
  const { page } = leo;
  const card = parcelCard(page, 'Quique Sin Teléfono');
  await card.getByRole('button', { name: 'Devolver o anular' }).click();
  const form = card.getByRole('form', { name: 'Devolver o anular el paquete para Quique Sin Teléfono' });
  await form.getByLabel('Qué pasó').selectOption({ label: 'Se devolvió al remitente' });
  await form.getByLabel('Motivo').fill('Nadie lo retiró en 15 días');
  await form.getByRole('button', { name: 'Registrar la salida' }).click();
  await expect(page.getByRole('status')).toContainText('El paquete para Quique Sin Teléfono salió de la guardia.');
  await expect(page.getByText('No hay paquetes esperando')).toBeVisible();
});

test('la administración ve el historial, sin recibir ni entregar', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Paquetes' }).click();
  await expect(page.getByRole('form', { name: 'Recibir un paquete' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Ver los últimos 200 paquetes' }).click();
  const rows = page.getByRole('row');
  await expect(rows.filter({ hasText: 'Quique Sin Teléfono' })).toContainText('Devuelto, ');
  await expect(rows.filter({ hasText: 'Quique Sin Teléfono' })).toContainText('Nadie lo retiró en 15 días');
  await expect(rows.filter({ hasText: 'Paz Destinataria' })).toContainText('Lo retiró Rita Vecina');
  await expect(rows.filter({ hasText: 'Paz Destinataria' }).getByRole('link', { name: 'Ver la firma' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Quique Sin Teléfono' }).getByRole('link', { name: 'Ver la firma' })).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Paz Destinataria' })).toContainText('Mercado Libre');
  await shot(page, '03-historial-de-paquetes');
});
