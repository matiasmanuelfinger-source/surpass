import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { createPrivateKey, hkdfSync, randomUUID, sign } from 'node:crypto';
import { Pool } from 'pg';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Puesto sin internet: con el turno abierto el puesto baja los datos que necesita. Si se corta la
 * conexión, el guardia sigue buscando y registrando en esa computadora; al volver, lo anotado se
 * sube solo y queda en los movimientos con la hora en que pasó.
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
const SOL = { name: 'Sol Guardia', email: 'sol.sinconexion@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

let sol: { context: BrowserContext; page: Page };
let communityId = '';

/** Un QR firmado como los de SurPass, con la clave que la API deriva de su secreto de pruebas. */
function signedQr(credentialId: string, community: string, secret = 'secreto-solo-para-pruebas-de-punta-a-punta') {
  const seedKey = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'surpass/qr-ed25519/v1', 32));
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seedKey]),
    format: 'der',
    type: 'pkcs8',
  });
  const hex = (id: string) => Buffer.from(id.replace(/-/g, ''), 'hex');
  const body = Buffer.concat([hex(credentialId), hex(community), Buffer.alloc(4)]);
  const bytes = Buffer.concat([body, sign(null, Buffer.concat([Buffer.from('SP1'), body]), key)]);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return `SP1${out}`;
}

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Los Talas sin Señal' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso norte' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita norte' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono',
      '51;Rosa Residente;24666111;propietario;11 5555-5151',
      '52;Tito Titular;24666222;propietario;11 5555-5252',
    ].join('\n'),
  });
  await post(`${base}/blocks`, { fullName: 'Mario Malo', documentNumber: '20111000', reason: 'Amenazó al guardia' });
  const member = await post(`${base}/members`, { email: SOL.email, fullName: SOL.name, role: 'guard' });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });

  // Una reserva del SUM en una hora, cargada en la base: la API solo deja reservar en el portal.
  const sum = await post(`${base}/amenities`, { name: 'SUM', opensAt: '00:00', closesAt: '23:30' });
  const lots = (await (await api.get(`${base}/lots`, { headers })).json()) as { id: string; code: string }[];
  const [rosa] = await (await api.get(`${base}/persons?search=24666111`, { headers })).json();
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    await pool.query("select set_config('app.community_id', $1, false)", [communityId]);
    await pool.query(
      `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, note, booked_by,
                                     booked_by_person_id, booked_by_name)
       values ($1, $2, $3, now() + interval '1 hour', now() + interval '3 hours', 'Cumpleaños', $4, $5,
               'Rosa Residente')`,
      [communityId, sum.id, lots.find((l) => l.code === '51')!.id, member.userId, rosa.id],
    );
  } finally {
    await pool.end();
  }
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

const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};
const toUpload = (page: Page) => page.getByRole('list', { name: 'Anotado sin conexión' });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  sol = await session(browser, SOL.email);
  await expect(sol.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await sol?.context.close();
});

test('al tomar el puesto se bajan los datos para trabajar sin conexión', async () => {
  const { page } = sol;
  const downloaded = page.waitForResponse((res) => res.url().includes('/guard/offline-package') && res.ok());
  await page.getByRole('button', { name: 'Tomar Garita norte' }).click();
  await expect(page.getByRole('heading', { name: 'Garita norte', level: 1 })).toBeVisible();
  await downloaded;
  // El panel lo guarda apenas llega la respuesta, no antes: se espera a que esté.
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('surpass:sin-conexion:')).length),
    )
    .toBe(1);
});

test('sin conexión el guardia busca, anota ingresos y salidas, y no deja entrar a un bloqueado', async () => {
  const { page, context } = sol;
  await context.setOffline(true);
  await expect(page.getByText('Sin conexión con el servidor.')).toBeVisible();
  await expect(page.getByText('Trabajás con los datos bajados a las')).toBeVisible();

  // Una residente, por su nombre y sin tilde.
  await search(page, 'rosa');
  await page.getByRole('button', { name: 'Registrar ingreso de Rosa Residente a la UF 51' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso anotado sin conexión: Rosa Residente, UF 51' }),
  ).toBeVisible();

  // Un bloqueado aparece como tal, aunque no haya conexión.
  await search(page, '20.111.000');
  await expect(page.getByRole('article', { name: 'Mario Malo tiene prohibido el ingreso' })).toContainText(
    'Amenazó al guardia',
  );

  // Sin conexión también se verifica la firma del QR: uno armado a mano no pasa.
  const forged = signedQr(randomUUID(), communityId, 'otra clave cualquiera');
  await search(page, forged);
  await expect(page.getByRole('alert').filter({ hasText: 'Ese código no es una invitación de SurPass o está dañado.' })).toBeVisible();
  await search(page, signedQr(randomUUID(), randomUUID()));
  await expect(page.getByRole('alert').filter({ hasText: 'Ese código es de una invitación para otro barrio.' })).toBeVisible();
  // Uno firmado de verdad pero que no está en los datos bajados: auténtico, sin invitación a la vista.
  await search(page, signedQr(randomUUID(), communityId));
  await expect(page.getByRole('alert').filter({ hasText: 'Ese QR no figura en los datos bajados.' })).toBeVisible();

  // Una visita que no figura: se llama a la UF y se anota quién atendió.
  await search(page, 'Pepe Visita');
  await page.getByRole('button', { name: 'Anotar visita autorizada por teléfono' }).click();
  const form = page.getByRole('form', { name: 'Visita autorizada por teléfono' });
  await expect(form.getByLabel('Nombre y apellido')).toHaveValue('Pepe Visita');
  await form.getByLabel('DNI (opcional)').fill('40111222');
  await form.getByLabel('UF').selectOption({ label: 'UF 52' });
  await expect(form.getByText('11 5555-5252')).toBeVisible();
  await form.getByRole('radio', { name: /Tito Titular/ }).check();
  await form.getByRole('button', { name: 'Registrar ingreso autorizado por teléfono' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso anotado sin conexión: Pepe Visita, UF 52' }),
  ).toBeVisible();

  const insideNow = page.getByRole('region', { name: /Adentro ahora/ });
  await expect(insideNow).toContainText('Pepe Visita');
  // Las reservas bajadas siguen a la vista sin conexión.
  await expect(page.getByRole('listitem', { name: 'Reserva de SUM, UF 51' })).toContainText('Por empezar');
  await expect(toUpload(page).getByRole('listitem')).toHaveCount(2);
  await shot(page, '01-puesto-sin-conexion');

  await page.getByRole('button', { name: 'Registrar salida de Pepe Visita' }).click();
  await expect(insideNow).not.toContainText('Pepe Visita');
  await expect(toUpload(page).getByRole('listitem')).toHaveCount(3);
});

test('sin conexión el puesto se vuelve a abrir, con lo anotado todavía por subir', async () => {
  const { page } = sol;
  // El trabajador del panel guardó el puesto mientras había conexión.
  await expect
    .poll(() => page.evaluate(async () => Boolean(await (await caches.open('surpass-puesto')).match(location.pathname))))
    .toBe(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Garita norte', level: 1 })).toBeVisible();
  await expect(page.getByText('Sin conexión con el servidor.')).toBeVisible();
  await expect(toUpload(page).getByRole('listitem')).toHaveCount(3);
  await search(page, 'rosa');
  await expect(page.getByRole('button', { name: /Rosa Residente/ }).first()).toBeVisible();
  await shot(page, '04-puesto-reabierto-sin-conexion');
});

test('al volver la conexión lo anotado se sube solo y queda en los movimientos', async () => {
  const { page, context } = sol;
  await context.setOffline(false);
  await expect(page.getByText('Se subieron 3 registros anotados sin conexión.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Sin conexión con el servidor.')).toBeHidden();
  const latest = page.getByRole('region', { name: 'Últimos movimientos' });
  await expect(latest).toContainText('Pepe Visita');
  await expect(latest).toContainText('Rosa Residente');
  await shot(page, '02-al-volver-la-conexion');
  await page.getByRole('button', { name: 'Entendido' }).click();

  await page.getByRole('link', { name: 'Ver todos los movimientos' }).click();
  const pepe = page.getByRole('row').filter({ hasText: 'Pepe Visita' }).filter({ hasText: 'Autorizó Tito Titular' });
  await expect(pepe).toHaveCount(1);
  await expect(pepe).toContainText('Sin conexión');
  await shot(page, '03-movimientos-sin-conexion');
});

test('al salir del sistema no quedan en la computadora los datos del barrio', async () => {
  const { page } = sol;
  await page.getByRole('button', { name: 'Salir' }).click();
  await expect(page).toHaveURL(/\/ingresar/);
  const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('surpass:')));
  expect(saved).toEqual([]);
  // Tampoco la pantalla del puesto guardada para abrirla sin conexión.
  await expect.poll(() => page.evaluate(() => caches.has('surpass-puesto'))).toBe(false);
});
