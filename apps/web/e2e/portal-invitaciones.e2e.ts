import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { goTo, fromHome } from './menu';
import { fakeQrCamera, showQr } from './camera';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la entrega 4: la administración le da el portal a una propietaria, ella invita
 * desde su teléfono, el invitado abre el enlace sin cuenta y recibe su QR, y la guardia lo lee
 * y registra el ingreso sin llamar a la UF.
 *
 * El barrio, el padrón, la guardia y la administradora se preparan por la API (eso ya lo
 * recorren los otros archivos). Todo lo de invitaciones se hace en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const GUARD = { name: 'Gino Guardia', email: 'gino.invitaciones@example.com' };
const ADMIN = { name: 'Ada Administradora', email: 'ada.invitaciones@example.com' };
const ANA = { name: 'Ana Gómez', email: 'ana.gomez@example.com' };
const BETO = { name: 'Beto Gómez', email: 'beto.gomez@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 844 };

let communityId = '';
let lot12 = '';
let activationUrl = '';
let guard: { context: BrowserContext; page: Page };
let admin: { context: BrowserContext; page: Page };
let ana: { context: BrowserContext; page: Page };
/** Enlaces y códigos que pasan de una persona a otra, como en la vida real. */
const pedro = { link: '', qr: '' };
const laura = { link: '', qr: '' };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  // Recién con la sesión abierta se puede ir a otra pantalla.
  await page.waitForURL(/\/b\//);
}

/** Navegador aparte, como el de otra persona. Con `phone`, del tamaño de un teléfono. */
async function newContext(browser: Browser, phone = false) {
  return browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
    ...(phone ? { viewport: PHONE } : {}),
  });
}

async function session(browser: Browser, email: string, phone = false) {
  const context = await newContext(browser, phone);
  const page = await context.newPage();
  await login(page, email);
  return { context, page };
}

const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};
const results = (page: Page) => page.locator('.resultados');
const insideList = (page: Page) => page.getByRole('region', { name: /Adentro ahora/ });
const liveList = (page: Page) => page.getByRole('region', { name: 'Vigentes y próximas' });
const sharedLink = (page: Page) => page.locator('.compartir .codigo-enlace');

/** Deja a la vista el formulario de invitación, cerrando el enlace de la anterior si quedó abierto. */
async function newInvitation(page: Page) {
  const again = page.getByRole('button', { name: 'Crear otra invitación' });
  if (await again.isVisible()) await again.click();
  await expect(page.getByRole('heading', { name: 'Nueva invitación' })).toBeVisible();
}

const noSidewaysScroll = async (page: Page, where: string) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `desborde horizontal en ${where}`).toBeLessThanOrEqual(0);
};

async function seed(api: APIRequestContext) {
  const auth = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers: auth })).json();

  communityId = (await post('/communities', { name: 'Solar de las Invitaciones' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono',
      '12;Ana Gómez;30.123.456;propietario;11 5555-1212',
      '12;Beto Gómez;31222333;conviviente;11 5555-3434',
      '15;Carla Ruiz;28999888;propietario;11 5555-1515',
    ].join('\n'),
  });
  lot12 = (await get(`${base}/lots`)).find((lot: { code: string }) => lot.code === '12').id;

  for (const [who, role] of [
    [GUARD, 'guard'],
    [ADMIN, 'community_admin'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }

  // El conviviente ya tiene su portal: el alta desde el panel se recorre con la propietaria.
  const beto = (await get(`${base}/persons?search=Beto`))[0];
  const access = await post(`${base}/members/residents`, { personId: beto.id, email: BETO.email });
  const link = await post(`${base}/members/${access.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  guard = await session(browser, GUARD.email);
  admin = await session(browser, ADMIN.email);
});

test.afterAll(async () => {
  for (const who of [guard, admin, ana]) await who?.context.close();
});

test('la administración le da acceso al portal a una propietaria desde la ficha de su UF', async () => {
  const { page } = admin;
  await page.goto(`/b/${communityId}/padron/lotes/${lot12}`);
  await expect(page.getByRole('heading', { name: 'UF 12', level: 1 })).toBeVisible();
  const anaRow = page.getByRole('row', { name: /Ana Gómez/ });
  const betoRow = page.getByRole('row', { name: /Beto Gómez/ });
  await expect(betoRow).toContainText('Con acceso');

  await anaRow.getByRole('button', { name: 'Dar acceso al portal a Ana Gómez' }).click();
  await page.getByLabel('Correo de Ana Gómez').fill(ANA.email);
  await page.getByRole('button', { name: 'Crear su acceso' }).click();

  await expect(page.getByRole('heading', { name: 'Enlace de activación para Ana Gómez' })).toBeVisible();
  const link = page.getByRole('region', { name: 'Enlace de activación' }).locator('.codigo-enlace');
  await expect(link).toContainText('/activar?token=');
  activationUrl = (await link.textContent()) ?? '';
  await expect(anaRow).toContainText('Sin activar');
  await shot(page, '01-dar-acceso-al-portal');
});

test('la propietaria activa su cuenta, entra a su inicio y de ahí a sus invitaciones', async ({ browser }) => {
  const context = await newContext(browser, true);
  const page = await context.newPage();
  ana = { context, page };
  await page.goto(activationUrl);
  await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repetí la contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Activar la cuenta' }).click();
  await login(page, ANA.email);

  await fromHome(page, 'Invitaciones');
  await expect(page.getByText('UF 12.')).toBeVisible();
  await expect(page.getByText('No hay invitaciones vigentes para la UF 12')).toBeVisible();
  // El portal no muestra nada de la administración ni de la guardia.
  await expect(page.getByRole('link', { name: 'Padrón' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Puesto de guardia' })).toHaveCount(0);
  await noSidewaysScroll(page, 'invitaciones');
  await shot(page, '02-portal-invitar');
});

test('la propietaria invita por un día y recibe el enlace para compartir', async () => {
  const { page } = ana;
  await page.getByLabel('A quién invitás').fill('Pedro Visita');
  await expect(page.getByRole('radio', { name: 'Un día' })).toBeChecked();
  await page.getByRole('button', { name: 'Crear invitación' }).click();

  await expect(page.getByRole('heading', { name: 'Invitación creada para Pedro Visita' })).toBeVisible();
  await expect(sharedLink(page)).toContainText('/i/');
  pedro.link = (await sharedLink(page).textContent()) ?? '';
  const whatsapp = await page.getByRole('link', { name: 'Enviar por WhatsApp' }).getAttribute('href');
  expect(whatsapp).toContain('https://wa.me/?text=');
  expect(decodeURIComponent(whatsapp ?? '')).toContain(pedro.link);
  expect(decodeURIComponent(whatsapp ?? '')).toContain('te invito a Solar de las Invitaciones, UF 12. Vale el ');

  const row = liveList(page).getByRole('listitem').filter({ hasText: 'Pedro Visita' });
  await expect(row).toContainText('Todavía no entró');
  await expect(row).toContainText('Falta que complete sus datos');
  await noSidewaysScroll(page, 'invitación creada');
  await shot(page, '03-invitacion-creada');
});

test('el invitado abre el enlace sin cuenta, completa todos sus datos y recibe el QR', async ({ browser }) => {
  const context = await newContext(browser, true);
  const page = await context.newPage();
  await page.goto(pedro.link);
  await expect(page.getByRole('heading', { name: 'Pedro Visita', level: 1 })).toBeVisible();
  await expect(page.getByText('Ana Gómez te invitó a la UF 12.')).toBeVisible();
  await expect(page.getByText('Solar de las Invitaciones')).toBeVisible();
  // Sin sus datos todavía no hay código.
  await expect(page.getByRole('img', { name: 'Código QR de tu invitación' })).toHaveCount(0);
  await expect(page.getByLabel('Nombre y apellido')).toHaveValue('Pedro Visita');
  await shot(page, '04-invitado-completa-datos');

  // Todos los datos son obligatorios: sin el teléfono el navegador no deja mandar.
  await page.getByLabel('Número de documento').fill('27.111.222');
  await page.getByLabel('Fecha de nacimiento').fill('1988-03-14');
  await page.getByRole('radio', { name: 'En vehículo' }).check();
  await page.getByLabel('Patente').fill('ac 456 de');
  await page.getByLabel('Marca, modelo y color').fill('Fiat Cronos gris');
  await page.getByRole('button', { name: 'Recibir mi código' }).click();
  await expect(page.getByRole('img', { name: 'Código QR de tu invitación' })).toHaveCount(0);
  expect(await page.getByLabel('Teléfono').evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);

  await page.getByLabel('Teléfono').fill('11 4567-8901');
  await page.getByRole('button', { name: 'Recibir mi código' }).click();

  await expect(page.getByRole('img', { name: 'Código QR de tu invitación' })).toBeVisible();
  await expect(page.getByText('Termina en 222')).toBeVisible();
  await expect(page.locator('.pase .patente')).toHaveText('AC456DE');
  await expect(page.getByText('Llegás en Fiat Cronos gris, patente AC456DE.')).toBeVisible();
  pedro.qr = (await page.locator('.pase-qr').getAttribute('data-codigo')) ?? '';
  expect(pedro.qr).toMatch(/^SP1[A-Z2-7]{40,}$/);
  await noSidewaysScroll(page, 'la página del invitado');
  await shot(page, '05-invitado-con-qr');

  // Los datos se cargan una sola vez: al volver a abrir el enlace ya no se piden.
  await page.reload();
  await expect(page.getByLabel('Número de documento')).toHaveCount(0);
  await expect(page.getByLabel('Fecha de nacimiento')).toHaveCount(0);
  await context.close();
});

test('un enlace que no existe no muestra datos de nadie', async ({ browser }) => {
  const context = await newContext(browser, true);
  const page = await context.newPage();
  await page.goto(`${pedro.link.slice(0, -4)}AAAA`);
  await expect(page.getByRole('heading', { name: 'No encontramos esta invitación' })).toBeVisible();
  await expect(page.getByText('Pedro Visita')).toHaveCount(0);
  await context.close();
});

test('la guardia lee el QR y el invitado entra sin llamar a la UF', async () => {
  const { page } = guard;
  await page.getByRole('button', { name: 'Tomar Puesto 1' }).click();
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();

  // El lector de códigos escribe el texto del QR y aprieta Enter, igual que el de DNI.
  await search(page, pedro.qr);
  await expect(page.getByRole('heading', { name: 'Ingreso de Pedro Visita' })).toBeVisible();
  await expect(page.getByText('Autorizado: visita con invitación de Ana Gómez para la UF 12')).toBeVisible();
  await expect(page.getByText('Documento declarado: 27.111.222')).toBeVisible();
  await expect(page.getByText('Llamá a la UF y marcá quién atendió')).toHaveCount(0);
  await expect(page.getByLabel('Patente')).toHaveValue('AC456DE');
  // Lo que completó el invitado ya está: la guardia no lo vuelve a pedir.
  await expect(page.getByLabel('Marca, modelo y color')).toHaveValue('Fiat Cronos gris');
  await expect(page.getByText('Lo completó el invitado: nació el 14/03/1988 · teléfono 11 4567-8901')).toBeVisible();
  await shot(page, '06-guardia-ficha-con-invitacion');

  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado' })).toHaveText(
    'Ingreso registrado: Pedro Visita, UF 12.',
  );
  await expect(insideList(page)).toContainText('Pedro Visita');
  await shot(page, '07-guardia-ingreso-registrado');
});

test('la propietaria ve en su portal que el invitado ya entró, sin recargar', async () => {
  const { page } = ana;
  const row = liveList(page).getByRole('listitem').filter({ hasText: 'Pedro Visita' });
  // Una invitación de un día ya usada pasa a Terminadas, con el aviso de que está adentro.
  const ended = page.getByRole('region', { name: 'Terminadas' }).getByRole('listitem').filter({ hasText: 'Pedro Visita' });
  await expect(ended).toContainText('Está adentro desde las', { timeout: 20_000 });
  await expect(ended).toContainText('Usada');
  await expect(row).toHaveCount(0);
  await shot(page, '08-portal-invitado-adentro');
});

test('el mismo QR no sirve para entrar dos veces', async () => {
  const { page } = guard;
  await search(page, pedro.qr);
  // Como está adentro, lo que se ofrece es registrar su salida.
  await results(page).getByRole('button', { name: 'Registrar salida de Pedro Visita' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Salida registrada' })).toBeVisible();

  await search(page, pedro.qr);
  await expect(results(page)).toContainText('Usada: no sirve para entrar ahora');
  await expect(results(page).getByRole('button', { name: /Registrar ingreso de Pedro Visita/ })).toHaveCount(0);
  await shot(page, '09-guardia-qr-usado');
});

test('con la cámara del teléfono la guardia lee el QR de la invitación', async () => {
  const { page, context } = guard;
  await expect(page.getByRole('button', { name: 'Leer el QR de la invitación con la cámara' })).toHaveCount(0);
  await fakeQrCamera(context);
  await page.reload();
  await page.getByRole('button', { name: 'Leer el QR de la invitación con la cámara' }).click();
  await expect(page.getByLabel('Cámara apuntando al QR')).toBeVisible();
  await showQr(page, pedro.qr);
  await expect(results(page)).toContainText('Usada: no sirve para entrar ahora');
  await expect(page.getByLabel('Quién entra o sale')).toHaveValue(pedro.qr);
  await expect(page.getByLabel('Cámara apuntando al QR')).toHaveCount(0);
});

test('un código que no es de SurPass se rechaza con una explicación', async () => {
  const { page } = guard;
  await search(page, `${pedro.qr.slice(0, -6)}AAAAAA`);
  await expect(results(page).getByRole('alert')).toContainText('Ese código no es una invitación de SurPass o está dañado');
});

test('una invitación anulada deja de servir en la guardia y en el teléfono del invitado', async ({ browser }) => {
  const { page } = ana;
  await newInvitation(page);
  await page.getByLabel('A quién invitás').fill('Laura Anulada');
  await page.getByText('Más datos, si los tenés').click();
  await page.getByLabel('Documento').fill('29555666');
  await page.getByRole('button', { name: 'Crear invitación' }).click();
  await expect(page.getByRole('heading', { name: 'Invitación creada para Laura Anulada' })).toBeVisible();
  laura.link = (await sharedLink(page).textContent()) ?? '';

  // Con el documento ya cargado por la propietaria, la invitada completa solo el resto.
  const guestContext = await newContext(browser, true);
  const guest = await guestContext.newPage();
  await guest.goto(laura.link);
  await expect(guest.getByText('Termina en 666')).toBeVisible();
  await expect(guest.getByLabel('Número de documento')).toHaveCount(0);
  await guest.getByLabel('Fecha de nacimiento').fill('1979-11-02');
  await guest.getByLabel('Teléfono').fill('11 2222-3333');
  await guest.getByRole('radio', { name: 'A pie' }).check();
  await guest.getByRole('button', { name: 'Recibir mi código' }).click();
  await expect(guest.getByRole('img', { name: 'Código QR de tu invitación' })).toBeVisible();
  await expect(guest.getByText('Llegás a pie.')).toBeVisible();
  laura.qr = (await guest.locator('.pase-qr').getAttribute('data-codigo')) ?? '';

  const row = liveList(page).getByRole('listitem').filter({ hasText: 'Laura Anulada' });
  await row.getByRole('button', { name: 'Anular' }).click();
  await row.getByRole('button', { name: 'Sí, anular la de Laura Anulada' }).click();
  await expect(page.getByText('Anulaste la invitación de Laura Anulada. Su código ya no sirve.')).toBeVisible();
  await expect(row).toHaveCount(0);

  await guest.reload();
  await expect(guest.getByText('Esta invitación fue anulada.')).toBeVisible();
  await expect(guest.getByRole('img', { name: 'Código QR de tu invitación' })).toHaveCount(0);
  await shot(guest, '10-invitado-anulada');
  await guestContext.close();

  await search(guard.page, laura.qr);
  await expect(results(guard.page)).toContainText('Anulada: no sirve para entrar ahora');
  await expect(results(guard.page).getByRole('button', { name: /Registrar ingreso de Laura Anulada/ })).toHaveCount(0);
});

test('un enlace abierto muchas veces seguidas pide esperar un minuto', async ({ browser }) => {
  // La página es pública: cada enlace admite 30 lecturas por minuto. Las primeras van directo a la API.
  const token = laura.link.split('/i/')[1];
  const api = await request.newContext({ baseURL: E2E_API_URL });
  for (let i = 0; i < 30; i++) await api.get(`/public/invitations/${token}`);
  expect((await api.get(`/public/invitations/${token}`)).status()).toBe(429);
  await api.dispose();

  const context = await newContext(browser, true);
  const page = await context.newPage();
  await page.goto(laura.link);
  await expect(page.getByRole('heading', { name: 'Esperá un minuto' })).toBeVisible();
  await expect(page.getByText('Laura Anulada')).toHaveCount(0);
  await context.close();
});

test('la titular autoriza a una empleada en forma permanente y la guardia la encuentra por nombre', async () => {
  const { page } = ana;
  await newInvitation(page);
  await page.getByLabel('A quién invitás').fill('Rosa Jardín');
  await page.getByRole('radio', { name: 'Permanente' }).check();
  // Todos los días y a toda hora, para que el recorrido no dependa de cuándo se corre.
  for (const day of ['Sábado', 'Domingo']) await page.getByRole('checkbox', { name: day }).check();
  await page.getByLabel('Desde las').fill('00:00');
  await page.getByLabel('Hasta las').fill('23:59');
  await page.getByLabel('Quién viene').selectOption({ label: 'Personal de la casa' });
  await page.getByText('Más datos, si los tenés').click();
  await page.getByLabel('Documento').fill('25333444');
  await shot(page, '11-portal-autorizacion-permanente');
  await page.getByRole('button', { name: 'Crear invitación' }).click();
  await expect(page.getByRole('heading', { name: 'Invitación creada para Rosa Jardín' })).toBeVisible();
  await expect(liveList(page).getByRole('listitem').filter({ hasText: 'Rosa Jardín' })).toContainText(
    'Todos los días, a cualquier hora',
  );

  const post = guard.page;
  await search(post, 'rosa jardin');
  await shot(post, '12-guardia-busqueda-con-invitacion');
  await results(post).getByRole('button', { name: 'Registrar ingreso de Rosa Jardín con su invitación' }).click();
  await expect(post.getByText('Autorizado: personal de la casa con invitación de Ana Gómez para la UF 12')).toBeVisible();
  await post.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(post.getByRole('status').filter({ hasText: 'Ingreso registrado' })).toHaveText(
    'Ingreso registrado: Rosa Jardín, UF 12.',
  );
  await insideList(post).getByRole('button', { name: 'Registrar salida de Rosa Jardín' }).click();
  await expect(post.getByRole('status').filter({ hasText: 'Salida registrada' })).toBeVisible();
});

test('una autorización permanente sirve otra vez, y un documento distinto queda marcado para el supervisor', async () => {
  const { page } = guard;
  await search(page, 'rosa');
  await results(page).getByRole('button', { name: 'Registrar ingreso de Rosa Jardín con su invitación' }).click();
  await page.getByLabel('Documento').fill('25333999');
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado' })).toHaveText(
    'Ingreso registrado: Rosa Jardín, UF 12. Quedó marcado para el supervisor: el documento no coincide con el de la invitación.',
  );
});

test('la administración ve en Movimientos quién invitó y lo que quedó para revisar', async () => {
  const { page } = admin;
  await page.goto(`/b/${communityId}/movimientos`);
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeVisible();
  const pedroRow = page.getByRole('row', { name: /Entró.*Pedro Visita/ });
  await expect(pedroRow).toContainText('Invitación de Ana Gómez');
  await expect(page.getByText('Revisar: el documento no coincide con el de la invitación')).toHaveCount(1);
  await shot(page, '13-movimientos-con-invitaciones');
});

test('la propietaria ve los movimientos de su UF, sin documentos', async () => {
  const { page } = ana;
  await goTo(page, 'Movimientos de mi UF');
  await expect(page.getByRole('heading', { name: 'Movimientos de mi UF', level: 1 })).toBeVisible();
  const ofPedro = page.getByRole('list', { name: 'Movimientos de la UF 12' }).getByRole('listitem').filter({ hasText: 'Pedro Visita' });
  await expect(ofPedro).toHaveCount(2);
  await expect(ofPedro.filter({ hasText: 'Entró' })).toContainText('Invitación de Ana Gómez');
  await expect(ofPedro.filter({ hasText: 'Salió' })).toBeVisible();
  await expect(page.getByText('27111222')).toHaveCount(0);
  await expect(page.getByText('27.111.222')).toHaveCount(0);
  await noSidewaysScroll(page, 'movimientos de mi UF');
  await shot(page, '14-portal-movimientos-del-lote');
});

test('un conviviente invita y ve las invitaciones de la UF, pero no crea permanentes ni anula las ajenas', async ({ browser }) => {
  const beto = await session(browser, BETO.email, true);
  const { page } = beto;
  await fromHome(page, 'Invitaciones');
  await expect(page.getByRole('radio', { name: 'Un día' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Permanente' })).toHaveCount(0);

  const rosa = liveList(page).getByRole('listitem').filter({ hasText: 'Rosa Jardín' });
  await expect(rosa).toContainText('Invitó Ana Gómez');
  await expect(rosa.getByRole('button', { name: 'Anular' })).toHaveCount(0);

  await page.getByLabel('A quién invitás').fill('Tito Amigo');
  await page.getByRole('button', { name: 'Crear invitación' }).click();
  await expect(page.getByRole('heading', { name: 'Invitación creada para Tito Amigo' })).toBeVisible();
  const tito = liveList(page).getByRole('listitem').filter({ hasText: 'Tito Amigo' });
  await expect(tito.getByRole('button', { name: 'Anular' })).toBeVisible();
  await beto.context.close();
});

test('la propietaria anuncia un delivery por horas, con cuánto puede quedarse', async () => {
  const { page } = ana;
  await page.goto(`/b/${communityId}/invitaciones`);
  await newInvitation(page);
  await page.getByLabel('A quién invitás').fill('Envío Farmacia');
  await page.getByLabel('Quién viene').selectOption({ label: 'Delivery' });
  await page.getByLabel('Llega desde las').fill('00:00');
  await page.getByLabel('Llega hasta las').fill('23:59');
  await page.getByLabel('Puede quedarse (minutos)').fill('20');
  await shot(page, '15-delivery-por-horas');
  await page.getByRole('button', { name: 'Crear invitación' }).click();
  await expect(page.getByRole('heading', { name: 'Invitación creada para Envío Farmacia' })).toBeVisible();
  const row = liveList(page).getByRole('listitem').filter({ hasText: 'Envío Farmacia' });
  await expect(row).toContainText(', de 00:00 a 23:59 · Delivery');

  // Una visita no tiene franja: los campos no aparecen.
  await newInvitation(page);
  await page.getByLabel('Quién viene').selectOption({ label: 'Visita' });
  await expect(page.getByLabel('Llega desde las')).toHaveCount(0);
});
