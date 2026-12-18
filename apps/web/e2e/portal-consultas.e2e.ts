import { deflateSync } from 'node:zlib';
import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { Pool } from 'pg';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';

/**
 * Recorrido de la entrega 5 (primera parte): llega una visita sin invitación, el guardia consulta
 * al lote por el portal, la propietaria lo ve en su teléfono con nombre, foto y motivo y responde,
 * y el guardia registra el ingreso sin llamar. También el rechazo, el paso a teléfono cuando nadie
 * responde a tiempo y la consulta que el guardia retira.
 *
 * El barrio, el padrón y las cuentas se preparan por la API (eso ya lo recorren los otros
 * archivos). Todo lo de la consulta se hace en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const GUARD = { name: 'Gino Guardia', email: 'gino.consultas@example.com' };
const SOFIA = { name: 'Sofía Supervisora', email: 'sofia.consultas@example.com' };
const ANA = { name: 'Ana Gómez', email: 'ana.consultas@example.com' };
const BETO = { name: 'Beto Gómez', email: 'beto.consultas@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 844 };
/** Espera de la guardia en este barrio antes de llamar: el mínimo que acepta la API. */
const WAIT_SECONDS = 15;

let communityId = '';
let guard: { context: BrowserContext; page: Page };
let sofia: { context: BrowserContext; page: Page };
let ana: { context: BrowserContext; page: Page };
let beto: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Foto de prueba: una silueta sobre fondo gris, como PNG armado a mano para no depender de archivos. */
function portrait(width = 320, height = 240): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const head = (x - width / 2) ** 2 + (y - height * 0.38) ** 2 < (height * 0.2) ** 2;
      const shoulders = ((x - width / 2) / (width * 0.3)) ** 2 + ((y - height * 1.05) / (height * 0.42)) ** 2 < 1;
      const tone = head || shoulders ? [58, 58, 58] : [196, 190, 178];
      raw.set(tone, row + 1 + x * 3);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  // Recién con la sesión abierta se puede ir a otra pantalla.
  await page.waitForURL(/\/b\//);
}

/** Navegador aparte, como el de otra persona. Con `phone`, del tamaño de un teléfono. */
async function session(browser: Browser, email: string, phone = false) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
    ...(phone ? { viewport: PHONE } : {}),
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
const openConsultations = (page: Page) => page.getByRole('region', { name: /Consultas al lote/ });
/** Aviso de la guardia en el portal del residente, por el nombre de la visita. */
const call = (page: Page, visitor: string) => page.getByRole('article', { name: `${visitor} quiere entrar a tu lote` });
const done = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

const noSidewaysScroll = async (page: Page, where: string) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `desborde horizontal en ${where}`).toBeLessThanOrEqual(0);
};

/** Carga una visita sin aviso hasta dejar elegido el lote, sin consultar todavía. */
async function fillVisit(
  page: Page,
  v: { name: string; document: string; lot: string; kind?: string; plate?: string; notes?: string; photo?: boolean },
) {
  await search(page, v.name);
  await page.getByRole('button', { name: 'Cargar visita sin aviso' }).click();
  await expect(page.getByRole('heading', { name: 'Visita sin aviso' })).toBeVisible();
  await page.getByLabel('Nombre y apellido').fill(v.name);
  await page.getByLabel('Documento').fill(v.document);
  if (v.kind) await page.getByRole('radio', { name: v.kind }).check();
  await page.getByLabel('Lote al que va').fill(v.lot);
  await page.getByRole('button', { name: `Lote ${v.lot}`, exact: true }).click();
  if (v.plate) await page.getByLabel('Patente').fill(v.plate);
  if (v.notes) await page.getByLabel('Observaciones').fill(v.notes);
  if (v.photo) {
    await page.getByLabel('Archivo de la foto').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: portrait() });
    await expect(page.getByAltText('Foto tomada en el puesto')).toBeVisible();
  }
}

const consult = (page: Page) => page.getByRole('button', { name: 'Consultar al lote por el portal' }).click();

async function seed(api: APIRequestContext) {
  const loginRes = await api.post('/auth/login', { data: SUPER_ADMIN });
  const auth = { Authorization: `Bearer ${(await loginRes.json()).accessToken}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: auth });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers: auth })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };

  communityId = (await post('/communities', { name: 'Solar de las Consultas' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 2' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono',
      '12;Ana Gómez;30.123.456;propietario;11 5555-1212',
      '12;Beto Gómez;31222333;conviviente;11 5555-3434',
      '15;Carla Ruiz;28999888;propietario;11 5555-1515',
    ].join('\n'),
  });

  for (const [who, role] of [
    [GUARD, 'guard'],
    [SOFIA, 'shift_supervisor'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    await activate(base, member.userId);
  }
  // Ana y Beto, del lote 12, usan el portal. Carla, del lote 15, no tiene cuenta.
  for (const resident of [ANA, BETO]) {
    const person = (await get(`${base}/persons?search=${encodeURIComponent(resident.name)}`))[0];
    const access = await post(`${base}/members/residents`, { personId: person.id, email: resident.email });
    await activate(base, access.userId);
  }

  // La espera antes de llamar es un ajuste del barrio que todavía no tiene pantalla: se fija en
  // la base, como lo hace soporte. Con el mínimo, el recorrido no espera un minuto entero.
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    await pool.query(`update communities set settings = settings || $2::jsonb where id = $1`, [
      communityId,
      JSON.stringify({ consultationTimeoutSeconds: WAIT_SECONDS }),
    ]);
  } finally {
    await pool.end();
  }
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  guard = await session(browser, GUARD.email);
  sofia = await session(browser, SOFIA.email);
  ana = await session(browser, ANA.email, true);
  beto = await session(browser, BETO.email);
  await guard.page.getByRole('button', { name: 'Tomar Puesto 1' }).click();
  await expect(guard.page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();
  await sofia.page.reload();
  await sofia.page.getByRole('button', { name: 'Tomar Puesto 2' }).click();
  await expect(sofia.page.getByRole('heading', { name: 'Puesto 2', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  for (const who of [guard, sofia, ana, beto]) await who?.context.close();
});

test('si nadie del lote usa el portal, el guardia sigue llamando por teléfono', async () => {
  const { page } = guard;
  await fillVisit(page, { name: 'Tito Sin Portal', document: '20111222', lot: '15' });
  await expect(page.getByRole('group', { name: 'Llamá al lote y marcá quién atendió' })).toContainText('11 5555-1515');
  await expect(page.getByRole('button', { name: 'Consultar al lote por el portal' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a la búsqueda' }).click();
});

test('el guardia consulta al lote por el portal, con la foto y el motivo', async () => {
  const { page } = guard;
  await fillVisit(page, {
    name: 'Pedro Visita',
    document: '27333444',
    lot: '12',
    plate: 'AC 456 DE',
    notes: 'Viene al cumpleaños de Beto',
    photo: true,
  });
  await expect(page.getByText('Ana Gómez y Beto Gómez responden desde el portal.')).toBeVisible();
  // Hasta que el guardia elige, no se ven los teléfonos ni se puede registrar el ingreso.
  await expect(page.getByRole('group', { name: 'Llamá al lote y marcá quién atendió' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Registrar ingreso' })).toHaveCount(0);
  await shot(page, '01-guardia-elige-como-consultar');

  await consult(page);
  await expect(page.getByText('Esperando la respuesta del lote 12')).toBeVisible();
  await expect(page.getByText('Se le avisó a Ana Gómez y Beto Gómez.')).toBeVisible();
  await expect(page.getByRole('timer')).toHaveText(/^0:(0\d|1[0-5])$/);
  // Lo que vio el lote ya no se cambia.
  await expect(page.getByLabel('Nombre y apellido')).toBeDisabled();
  await expect(page.getByLabel('Patente')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Registrar ingreso' })).toHaveCount(0);
  await shot(page, '02-guardia-espera-la-respuesta');
});

test('la propietaria lo ve en su teléfono en segundos, en la pantalla del portal que tenga abierta', async () => {
  const { page } = ana;
  // No recarga nada: estaba mirando sus invitaciones.
  const card = call(page, 'Pedro Visita');
  await expect(card).toBeVisible();
  await expect(card).toContainText('La guardia consulta desde Acceso principal, Puesto 1');
  await expect(card).toContainText('Visita para el lote 12');
  await expect(card).toContainText('AC456DE');
  await expect(card).toContainText('Motivo: Viene al cumpleaños de Beto');
  // El documento de la visita no viaja al portal.
  await expect(card).not.toContainText('27333444');
  await expect(card).not.toContainText('27.333.444');
  const photo = card.getByAltText('Foto de Pedro Visita tomada en el acceso');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  await noSidewaysScroll(page, 'el aviso de la guardia');
  await shot(page, '03-portal-aviso-en-el-telefono');

  // También le llegó al conviviente, que estaba en otra pantalla del portal.
  await beto.page.goto(`/b/${communityId}/mi-lote`);
  await expect(call(beto.page, 'Pedro Visita')).toBeVisible();
});

test('aprueba desde el teléfono y el guardia registra el ingreso sin llamar', async () => {
  await call(ana.page, 'Pedro Visita').getByRole('button', { name: 'Aprobar el ingreso' }).click();
  await expect(done(ana.page, 'la guardia ya sabe que aprobaste el ingreso de Pedro Visita')).toBeVisible();
  await expect(call(ana.page, 'Pedro Visita')).toHaveCount(0);
  await shot(ana.page, '04-portal-respuesta-enviada');
  // Al conviviente se le va solo: ya respondió otro.
  await expect(call(beto.page, 'Pedro Visita')).toHaveCount(0);

  const { page } = guard;
  await expect(page.getByText('Aprobado: Ana Gómez respondió desde el portal')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Llamá al lote y marcá quién atendió' })).toHaveCount(0);
  await shot(page, '05-guardia-ve-la-aprobacion');
  await page.getByRole('button', { name: 'Registrar ingreso' }).click();
  await expect(done(page, 'Ingreso registrado: Pedro Visita, lote 12.')).toBeVisible();
  await expect(insideList(page)).toContainText('Pedro Visita');
  await expect(openConsultations(page)).toHaveCount(0);
});

test('en los movimientos queda quién aprobó y por dónde, con la foto de la consulta', async () => {
  await ana.page.goto(`/b/${communityId}/mi-lote`);
  const mine = ana.page.getByRole('list', { name: 'Movimientos del lote 12' });
  await expect(mine.getByRole('listitem').filter({ hasText: 'Pedro Visita' })).toContainText('Autorizó Ana Gómez desde el portal');

  const { page } = sofia;
  await page.goto(`/b/${communityId}/movimientos`);
  const row = page.getByRole('row', { name: /Pedro Visita/ });
  await expect(row).toContainText('Autorizó Ana Gómez desde el portal');
  await expect(row.getByAltText('Foto de Pedro Visita')).toBeVisible();
  await page.goto(`/b/${communityId}/guardia`);
});

test('mientras espera, el guardia atiende a otro y retoma la consulta desde el costado', async () => {
  const { page } = guard;
  await fillVisit(page, { name: 'Raúl Vendedor', document: '25888999', lot: '12', kind: 'Delivery', notes: 'Trae un paquete' });
  await consult(page);
  await expect(page.getByText('Esperando la respuesta del lote 12')).toBeVisible();
  await page.getByRole('button', { name: 'Volver a la búsqueda' }).click();

  const open = openConsultations(page);
  await expect(open.getByRole('listitem').filter({ hasText: 'Raúl Vendedor' })).toContainText('Esperando respuesta');
  await expect(page.getByLabel('Quién entra o sale')).toBeFocused();
});

test('el conviviente rechaza desde el portal: la visita no entra y el guardia se entera', async () => {
  const card = call(beto.page, 'Raúl Vendedor');
  await expect(card).toContainText('Delivery para el lote 12');
  // Rechazar pide una segunda confirmación: frena a esa persona por 12 horas.
  await card.getByRole('button', { name: 'Rechazar' }).click();
  await shot(beto.page, '06-portal-confirmar-rechazo');
  await card.getByRole('button', { name: 'Sí, que no entre' }).click();
  await expect(done(beto.page, 'la guardia ya sabe que Raúl Vendedor no entra a tu lote')).toBeVisible();
  await expect(call(ana.page, 'Raúl Vendedor')).toHaveCount(0);

  const { page } = guard;
  const item = openConsultations(page).getByRole('listitem').filter({ hasText: 'Raúl Vendedor' });
  await expect(item).toContainText('Rechazó Beto Gómez');
  await shot(page, '07-guardia-ve-el-rechazo-al-costado');
  await item.getByRole('button', { name: 'Retomar la consulta por Raúl Vendedor' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Rechazado: Beto Gómez respondió desde el portal que no entra' })).toBeVisible();
  await expect(page.getByText('Solo un supervisor puede autorizar el ingreso, con motivo escrito.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Registrar ingreso' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Consultar al lote por el portal' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a la búsqueda' }).click();

  // Volver a consultar por la misma visita no saltea el rechazo.
  await fillVisit(page, { name: 'Raúl Vendedor', document: '25888999', lot: '12', kind: 'Delivery' });
  await consult(page);
  await expect(page.getByRole('alert').filter({ hasText: 'El lote rechazó esta visita.' })).toBeVisible();
  await page.getByRole('button', { name: 'Volver a la búsqueda' }).click();
});

test('la supervisora ve el rechazo hecho por el portal y puede autorizar el ingreso con motivo', async () => {
  const { page } = sofia;
  await page.goto(`/b/${communityId}/movimientos`);
  const rejected = page.getByRole('row', { name: /Raúl Vendedor/ });
  await expect(rejected).toContainText('Beto Gómez');
  await expect(rejected).toContainText('Desde el portal');

  await page.goto(`/b/${communityId}/guardia`);
  await openConsultations(page).getByRole('button', { name: 'Retomar la consulta por Raúl Vendedor' }).click();
  await expect(page.getByText('Como supervisor podés autorizar el ingreso igual, con el motivo por escrito.')).toBeVisible();
  await page.getByLabel('Motivo para autorizar el ingreso a pesar del rechazo').fill('El paquete es para la administración');
  await page.getByRole('button', { name: 'Autorizar el ingreso con este motivo' }).click();
  await expect(done(page, 'Ingreso registrado: Raúl Vendedor, lote 12.')).toBeVisible();
  // Con la visita adentro, el rechazo deja de figurar entre las consultas de los puestos.
  await expect(openConsultations(page)).toHaveCount(0);
  await expect(openConsultations(guard.page)).toHaveCount(0);
});

test('si nadie responde a tiempo aparecen los teléfonos y el guardia asienta la llamada', async () => {
  const { page } = guard;
  await fillVisit(page, { name: 'Nora Tardía', document: '29555666', lot: '12', kind: 'Servicio' });
  await consult(page);
  await expect(page.getByText('Esperando la respuesta del lote 12')).toBeVisible();
  await expect(call(ana.page, 'Nora Tardía')).toBeVisible();

  // Pasada la espera del barrio, el puesto pide llamar y muestra a quién.
  await expect(page.getByText('Nadie respondió todavía: llamá al lote 12')).toBeVisible({ timeout: (WAIT_SECONDS + 10) * 1000 });
  await expect(page.getByRole('timer')).toHaveText('0:00');
  const phones = page.getByRole('group', { name: 'Llamá al lote y marcá quién atendió' });
  await expect(phones).toContainText('11 5555-1212');
  await expect(phones).toContainText('11 5555-3434');
  await shot(page, '08-guardia-pasa-al-telefono');
  // La consulta sigue abierta en el portal mientras el guardia llama.
  await expect(call(ana.page, 'Nora Tardía')).toBeVisible();

  await phones.getByRole('radio', { name: /Ana Gómez/ }).check();
  await page.getByRole('button', { name: 'Registrar ingreso' }).click();
  await expect(done(page, 'Ingreso registrado: Nora Tardía, lote 12.')).toBeVisible();
  // Resuelta por teléfono, la consulta se retira sola del portal.
  await expect(call(ana.page, 'Nora Tardía')).toHaveCount(0);
  await expect(openConsultations(page).getByRole('listitem').filter({ hasText: 'Nora Tardía' })).toHaveCount(0);

  await ana.page.goto(`/b/${communityId}/mi-lote`);
  const mine = ana.page.getByRole('list', { name: 'Movimientos del lote 12' });
  await expect(mine.getByRole('listitem').filter({ hasText: 'Nora Tardía' })).toContainText('Autorizó Ana Gómez por teléfono');
});

test('el guardia retira la consulta si la visita se va, y puede llamar por teléfono sin pasar por el portal', async () => {
  const { page } = guard;
  await fillVisit(page, { name: 'Iván Apurado', document: '24111000', lot: '12' });
  await consult(page);
  await expect(call(ana.page, 'Iván Apurado')).toBeVisible();
  await page.getByRole('button', { name: 'Retirar la consulta' }).click();
  await expect(done(page, 'Consulta retirada. Si la visita sigue acá, llamá al lote.')).toBeVisible();
  await expect(call(ana.page, 'Iván Apurado')).toHaveCount(0);
  // Con la consulta retirada quedan los teléfonos, y se puede volver al portal.
  await expect(page.getByRole('group', { name: 'Llamá al lote y marcá quién atendió' })).toBeVisible();
  await expect(page.getByLabel('Nombre y apellido')).toBeEnabled();
  await page.getByRole('button', { name: 'Mejor consultar por el portal' }).click();
  await expect(page.getByRole('button', { name: 'Consultar al lote por el portal' })).toBeVisible();

  await page.getByRole('button', { name: 'Llamar por teléfono' }).click();
  await page.getByRole('radio', { name: /Beto Gómez/ }).check();
  await page.getByRole('button', { name: 'El lote rechazó la visita' }).click();
  await expect(done(page, 'Rechazo registrado: Iván Apurado no ingresa al lote 12.')).toBeVisible();
  await expect(openConsultations(page).getByRole('listitem').filter({ hasText: 'Iván Apurado' })).toHaveCount(0);
});
