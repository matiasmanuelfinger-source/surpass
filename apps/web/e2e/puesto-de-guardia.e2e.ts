import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la entrega 3: dos guardias trabajan a la vez en dos puestos del mismo barrio,
 * una supervisora corrige y pasa por alto un rechazo, y la administración mira el día.
 *
 * El barrio, el padrón y las cuentas se preparan por la API (eso ya lo recorre panel.e2e.ts).
 * Todo lo del puesto de guardia se hace en el navegador.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const GABI = { name: 'Gabi Guardia', email: 'gabi@example.com' };
const HUGO = { name: 'Hugo Guardia', email: 'hugo@example.com' };
const SOFIA = { name: 'Sofía Supervisora', email: 'sofia@example.com' };
const ADMIN = { name: 'Alma Administradora', email: 'alma@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

/** PNG de 8x8 para probar la carga de una foto desde un archivo. */
const SMALL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4tsoLK2IYWhIA4Fxyga+xNWoAAAAASUVORK5CYII=',
  'base64',
);

let communityId = '';
let gabi: { context: BrowserContext; page: Page };
let hugo: { context: BrowserContext; page: Page };
let sofia: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
}

async function session(browser: Browser, email: string) {
  // Las capturas para mostrar se sacan en alta resolución.
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  const page = await context.newPage();
  await login(page, email);
  return { context, page };
}

const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};

const insideList = (page: Page) => page.getByRole('region', { name: /Adentro ahora/ });
const latest = (page: Page) => page.getByRole('region', { name: 'Últimos movimientos' });

/** Carga una visita sin aviso hasta dejar elegida la UF y quién atendió. */
async function fillVisit(page: Page, v: { name: string; document: string; lot: string; answeredBy: string; kind?: string }) {
  await page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();
  await expect(page.getByRole('heading', { name: 'Visita sin aviso' })).toBeVisible();
  await page.getByLabel('Nombre y apellido').fill(v.name);
  await page.getByLabel('Documento').fill(v.document);
  if (v.kind) await page.getByRole('radio', { name: v.kind }).check();
  await page.getByLabel('UF a la que va').fill(v.lot);
  await page.getByRole('button', { name: `UF ${v.lot}`, exact: true }).click();
  await page.getByRole('radio', { name: new RegExp(v.answeredBy) }).check();
}

async function seed(api: APIRequestContext) {
  const auth = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };

  communityId = (await post('/communities', { name: 'Altos del Puesto' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 2' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono;patente',
      '12;Ana Gómez;30.123.456;propietario;11 5555-1212;AB 123 CD',
      '12;Beto Gómez;31222333;conviviente;11 5555-3434;',
      '12;Emilia Ruiz;33444555;empleada;;',
      '15;Carla Ruiz;28999888;propietario;11 5555-1515;',
    ].join('\n'),
  });
  for (const [who, role] of [
    [GABI, 'guard'],
    [HUGO, 'guard'],
    [SOFIA, 'shift_supervisor'],
    [ADMIN, 'community_admin'],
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
  gabi = await session(browser, GABI.email);
  hugo = await session(browser, HUGO.email);
  sofia = await session(browser, SOFIA.email);
});

test.afterAll(async () => {
  for (const who of [gabi, hugo, sofia]) await who.context.close();
});

test('el guardia entra directo al puesto de guardia y toma su puesto', async () => {
  const { page } = gabi;
  await expect(page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Usuarios' })).toHaveCount(0);
  await expect(page.getByText('Nadie de turno')).toHaveCount(2);
  await shot(page, '01-tomar-puesto');

  await page.getByRole('button', { name: 'Tomar Puesto 1' }).click();
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();
  await expect(page.getByLabel('Quién entra o sale')).toBeFocused();
  await expect(page.getByText('No hay visitas adentro.')).toBeVisible();
});

test('el segundo guardia ve quién está de turno y toma el otro puesto', async () => {
  const { page } = hugo;
  await page.reload();
  await expect(page.getByText('De turno: Gabi Guardia')).toBeVisible();
  await page.getByRole('button', { name: 'Tomar Puesto 2' }).click();
  await expect(page.getByRole('heading', { name: 'Puesto 2', level: 1 })).toBeVisible();
});

test('la supervisora también empieza su turno: desde ese momento ve lo que pasa en el barrio', async () => {
  const { page } = sofia;
  await page.reload();
  await expect(page.getByText('De turno: Gabi Guardia')).toBeVisible();
  await page.getByRole('button', { name: 'Tomar Puesto 1' }).click();
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();
});

test('una propietaria entra en dos pasos, buscándola por apellido sin acento', async () => {
  const { page } = gabi;
  await search(page, 'gomez');
  const card = page.getByRole('article').filter({ hasText: 'Ana Gómez' });
  await expect(card).toContainText('DNI 30.123.456');
  await expect(card).toContainText('Propietario de la UF 12');
  await card.getByRole('button', { name: 'Registrar ingreso de Ana Gómez' }).click();

  await expect(page.getByRole('heading', { name: 'Ingreso de Ana Gómez' })).toBeVisible();
  await expect(page.getByText('Autorizado: propietario de la UF 12')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Registrar ingreso', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Ana Gómez, UF 12.' })).toBeVisible();
  await expect(page.getByLabel('Quién entra o sale')).toBeFocused();
  await expect(latest(page).getByRole('listitem').first()).toContainText('Entró');
  await expect(latest(page).getByRole('listitem').first()).toContainText('Ana Gómez');
  // Una residente no queda en la lista de visitas adentro.
  await expect(page.getByText('No hay visitas adentro.')).toBeVisible();
});

test('pasar el DNI por el lector lleva directo a la ficha de la persona', async () => {
  const { page } = gabi;
  await search(page, '00123456789@GOMEZ@BETO@M@31222333@B@22/11/1984@12/03/2018@204');
  await expect(page.getByRole('heading', { name: 'Ingreso de Beto Gómez' })).toBeVisible();
  await expect(page.getByText('Autorizado: conviviente de la UF 12')).toBeVisible();
  await page.getByRole('radio', { name: 'En vehículo' }).check();
  await page.getByLabel('Patente').fill('ab 123 cd');
  await page.getByLabel('Acompañantes').fill('2');
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Beto Gómez, UF 12.' })).toBeVisible();
});

test('una visita sin aviso entra con foto cuando un residente la autoriza por teléfono', async () => {
  const { page } = gabi;
  await search(page, 'Valentín Visita');
  await expect(page.getByText('No hay nadie en el padrón ni adentro que coincida')).toBeVisible();
  await page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();

  await expect(page.getByText('Sin autorización previa: tiene que aprobar la UF.')).toBeVisible();
  await expect(page.getByLabel('Nombre y apellido')).toHaveValue('Valentín Visita');
  await page.getByLabel('Documento').fill('25.111.222');
  await page.getByLabel('UF a la que va').fill('1');
  await expect(page.getByRole('button', { name: 'UF 15', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'UF 12', exact: true }).click();

  // A quién llamar: residentes con su teléfono. La empleada no puede autorizar y no aparece.
  const consult = page.getByRole('group', { name: 'Llamá a la UF y marcá quién atendió' });
  await expect(consult).toContainText('Ana Gómez');
  await expect(consult).toContainText('11 5555-1212');
  await expect(consult).toContainText('Beto Gómez');
  await expect(consult).not.toContainText('Emilia Ruiz');
  await consult.getByRole('radio', { name: /Ana Gómez/ }).check();

  await page.getByRole('button', { name: 'Sacar foto' }).click();
  await page.getByRole('button', { name: 'Capturar' }).click();
  await expect(page.getByAltText('Foto tomada en el puesto')).toBeVisible();
  await shot(page, '02-ficha-visita');

  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Valentín Visita, UF 12.' })).toBeVisible();
  await expect(insideList(page).getByRole('listitem')).toHaveCount(1);
  await expect(insideList(page)).toContainText('Valentín Visita');
  await expect(insideList(page)).toContainText('Visita · UF 12');
});

test('lo que registra un puesto aparece solo en el otro, sin recargar', async () => {
  // Hugo no tocó nada desde que tomó el puesto: la visita que cargó Gabi ya está en su pantalla.
  await expect(insideList(hugo.page)).toContainText('Valentín Visita');
  await expect(latest(hugo.page)).toContainText('Puesto 1');

  await search(hugo.page, 'x');
  await fillVisit(hugo.page, { name: 'Dani Delivery', document: '40555666', lot: '15', answeredBy: 'Carla Ruiz', kind: 'Delivery' });
  await hugo.page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(hugo.page.getByRole('status').filter({ hasText: 'Ingreso registrado: Dani Delivery, UF 15.' })).toBeVisible();

  await expect(insideList(gabi.page)).toContainText('Dani Delivery', { timeout: 4000 });
  await expect(insideList(gabi.page).getByRole('listitem')).toHaveCount(2);
  await expect(latest(gabi.page).getByRole('listitem').first()).toContainText('Puesto 2');
  await shot(gabi.page, '03-puesto-con-movimientos');
});

test('la salida se registra desde la lista de adentro y el otro puesto la ve', async () => {
  await hugo.page.getByRole('button', { name: 'Registrar salida de Valentín Visita' }).click();
  await expect(hugo.page.getByRole('status').filter({ hasText: 'Salida registrada: Valentín Visita.' })).toBeVisible();
  await expect(insideList(gabi.page)).not.toContainText('Valentín Visita', { timeout: 4000 });
  await expect(latest(gabi.page).getByRole('listitem').first()).toContainText('Salió');
});

test('buscar a quien está adentro ofrece registrar su salida, también por documento', async () => {
  const { page } = gabi;
  await search(page, '40555666');
  const card = page.getByRole('article').filter({ hasText: 'Dani Delivery' });
  await expect(card).toContainText('adentro desde las');
  await expect(card.getByRole('button', { name: 'Registrar salida de Dani Delivery' })).toBeVisible();
});

test('si la persona ya figura adentro, el sistema avisa antes de registrar otro ingreso', async () => {
  const { page } = gabi;
  await fillVisit(page, { name: 'Dani Delivery', document: '40555666', lot: '15', answeredBy: 'Carla Ruiz', kind: 'Delivery' });
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  const warning = page.getByRole('alert').filter({ hasText: 'Esta persona figura adentro desde las' });
  await expect(warning).toContainText('en la UF 15');
  await expect(insideList(page).getByRole('listitem')).toHaveCount(1);

  await warning.getByRole('button', { name: 'Registrar el ingreso igual' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Dani Delivery, UF 15.' })).toBeVisible();
  // Se cerró la permanencia anterior: sigue habiendo una sola.
  await expect(insideList(page).getByRole('listitem')).toHaveCount(1);
});

test('un rechazo queda registrado y el guardia no puede pasarlo por alto', async () => {
  const { page } = gabi;
  await search(page, 'Víctor Vendedor');
  await fillVisit(page, { name: 'Víctor Vendedor', document: '22333444', lot: '12', answeredBy: 'Ana Gómez' });
  await page.getByRole('button', { name: 'La UF rechazó la visita' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Rechazo registrado: Víctor Vendedor no ingresa a la UF 12.' })).toBeVisible();

  // Vuelve a intentar diciendo que ahora autorizó el otro residente.
  await search(page, 'Víctor Vendedor');
  await fillVisit(page, { name: 'Víctor Vendedor', document: '22333444', lot: '12', answeredBy: 'Beto Gómez' });
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.locator('.aviso.error')).toHaveText(
    'La UF rechazó esta visita. Solo un supervisor puede autorizar el ingreso, con motivo escrito.',
  );
  await expect(page.getByLabel('Motivo para autorizar el ingreso a pesar del rechazo')).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a la búsqueda' }).click();
  await expect(insideList(page)).not.toContainText('Víctor Vendedor');
});

test('sin cámara disponible, la foto se elige como archivo', async ({ browser }) => {
  const context = await browser.newContext({ storageState: await hugo.context.storageState() });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
  });
  const page = await context.newPage();
  await page.goto(`/b/${communityId}/guardia`);
  await search(page, 'Fabi Fotografiada');
  await fillVisit(page, { name: 'Fabi Fotografiada', document: '26777888', lot: '15', answeredBy: 'Carla Ruiz' });
  await expect(page.getByRole('button', { name: 'Sacar foto' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Elegir foto' })).toBeVisible();
  await page.getByLabel('Archivo de la foto').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: SMALL_PNG });
  await expect(page.getByAltText('Foto tomada en el puesto')).toBeVisible();
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Fabi Fotografiada, UF 15.' })).toBeVisible();
  await context.close();
});

test('el guardia ve los movimientos de su turno y los rechazos, pero no puede corregir', async () => {
  const { page } = gabi;
  await page.getByRole('link', { name: 'Ver todos los movimientos' }).click();
  await expect(page.getByRole('heading', { name: 'Movimientos del turno', level: 1 })).toBeVisible();
  const visit = page.getByRole('row', { name: /Entró Visita Valentín Visita/ });
  await expect(visit).toContainText('DNI 25.111.222');
  await expect(visit).toContainText('Autorizó Ana Gómez');
  await expect(visit).toContainText('Puesto 1');
  await expect(page.getByRole('row', { name: /Entró Residente Beto Gómez/ })).toContainText('AB123CD');
  await expect(page.getByRole('row', { name: /Salió Delivery Dani Delivery/ })).toContainText(
    'Salida no registrada: se cerró al registrar un nuevo ingreso.',
  );
  const rejected = page.getByRole('heading', { name: 'Visitas rechazadas' }).locator('..');
  await expect(rejected.getByRole('row', { name: /Víctor Vendedor/ })).toContainText('Ana Gómez');
  await expect(page.getByRole('button', { name: /Corregir/ })).toHaveCount(0);
  await shot(page, '04-movimientos-del-turno');
});

test.describe('con la sesión de la supervisora', () => {
  let page: Page;

  test.beforeAll(() => {
    page = sofia.page;
  });

  test('pasa por alto el rechazo con un motivo escrito', async () => {
    await search(page, 'Víctor Vendedor');
    await page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();
    await page.getByLabel('Documento').fill('22333444');
    await page.getByLabel('UF a la que va').fill('12');
    await page.getByRole('button', { name: 'UF 12', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Llamá a la UF y marcá quién atendió' })).toBeVisible();
    await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
    await expect(page.locator('.aviso.error')).toContainText('La UF rechazó esta visita.');

    const override = page.getByRole('button', { name: 'Autorizar el ingreso con este motivo' });
    await expect(override).toBeDisabled();
    await page.getByLabel('Motivo para autorizar el ingreso a pesar del rechazo').fill('La titular llamó a la guardia y pidió que pase');
    await override.click();
    await expect(page.getByRole('status').filter({ hasText: 'Ingreso registrado: Víctor Vendedor, UF 12.' })).toBeVisible();
  });

  test('corrige un nombre mal cargado: queda marcado como corregido con su motivo', async () => {
    await page.getByRole('link', { name: 'Movimientos', exact: true }).click();
    await expect(page.getByRole('row', { name: /Víctor Vendedor/ }).first()).toContainText(
      'Supervisor: La titular llamó a la guardia y pidió que pase',
    );
    await page.getByRole('button', { name: 'Corregir el movimiento de Fabi Fotografiada' }).click();
    const form = page.getByRole('form', { name: 'Corregir el movimiento de Fabi Fotografiada' });
    await form.getByLabel('Nombre y apellido').fill('Fabiana Fotografiada');
    await form.getByRole('button', { name: 'Guardar corrección' }).click();
    await expect(form.locator('.aviso.error')).toHaveText('Escribí el motivo de la corrección.');
    await form.getByLabel('Motivo de la corrección').fill('Nombre incompleto');
    await form.getByRole('button', { name: 'Guardar corrección' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Corrección guardada.' })).toBeVisible();
    const row = page.getByRole('row', { name: /Fabiana Fotografiada/ });
    await expect(row).toContainText('Corregido');
    await expect(row).toContainText('Nombre incompleto (Sofía Supervisora)');
    await expect(page.getByRole('row', { name: /Fabi Fotografiada/ })).toHaveCount(0);
  });

  test('anula un ingreso cargado por error y la persona deja de figurar adentro', async () => {
    await page.getByRole('button', { name: 'Corregir el movimiento de Fabiana Fotografiada' }).click();
    const form = page.getByRole('form', { name: 'Corregir el movimiento de Fabiana Fotografiada' });
    await form.getByLabel('Motivo de la corrección').fill('Se cargó por error');
    await form.getByRole('button', { name: 'Anular el movimiento' }).click();
    await form.getByRole('button', { name: 'Sí, anular' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Movimiento de Fabiana Fotografiada anulado.' })).toBeVisible();
    const row = page.getByRole('row', { name: /Fabiana Fotografiada/ });
    await expect(row).toContainText('Anulado');
    await expect(row.getByRole('button', { name: /Corregir/ })).toHaveCount(0);
    // En una pantalla de escritorio la tabla entra entera, sin desplazarse de costado.
    const table = page.locator('.tabla-caja').first();
    expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await shot(page, '05-movimientos-correccion');

    await page.getByRole('link', { name: 'Puesto de guardia' }).click();
    await expect(insideList(page)).toContainText('Dani Delivery');
    await expect(insideList(page)).not.toContainText('Fabiana Fotografiada');
  });
});

test('la administración ve los movimientos del día con su foto, sin acceso al puesto', async ({ browser }) => {
  const { page, context } = await session(browser, ADMIN.email);
  await expect(page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Puesto de guardia' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Movimientos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeVisible();

  const visit = page.getByRole('row', { name: /Entró Visita Valentín Visita/ });
  const photo = visit.getByAltText('Foto de Valentín Visita');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: /Corregir/ })).toHaveCount(0);
  await shot(page, '06-movimientos-del-dia');

  await page.getByLabel('Día').fill('2020-01-01');
  await expect(page.getByText('No hay movimientos ese día')).toBeVisible();

  await page.goto(`/b/${communityId}/guardia`);
  await expect(page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible();
  await context.close();
});

test('en un teléfono el puesto entra en el ancho sin desplazarse de costado', async () => {
  const { page } = hugo;
  await page.setViewportSize({ width: 390, height: 800 });
  for (const path of ['guardia', 'movimientos']) {
    await page.goto(`/b/${communityId}/${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `desborde horizontal en ${path}`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('al cerrar el turno se muestra el resumen y se cierra la sesión del puesto', async () => {
  const { page } = gabi;
  await page.goto(`/b/${communityId}/guardia`);
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  await page.getByRole('button', { name: 'Sí, cerrar el turno' }).click();
  await expect(page.getByRole('heading', { name: 'Turno cerrado', level: 1 })).toBeVisible();
  // Gabi registró: Ana, Beto, Valentín y Dani (segunda vez) como ingresos; la salida no registrada de Dani; un rechazo.
  await expect(page.locator('.resumen dd')).toHaveText(['4', '1', '1', '2', '0']);
  await shot(page, '07-turno-cerrado');

  await expect(page.getByRole('status').filter({ hasText: 'se cerró tu sesión' })).toBeVisible();
  await page.getByRole('button', { name: 'Ir a ingresar' }).click();
  await expect(page).toHaveURL(/\/ingresar\?cerrado=turno$/);
  await expect(page.getByRole('status')).toContainText('Cerraste tu turno y tu sesión');
  await page.goto(`/b/${communityId}/guardia`);
  await expect(page).toHaveURL(/\/ingresar$/);
});
