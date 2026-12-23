import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { Pool } from 'pg';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Toque de queda: la administración fija desde qué hora no puede seguir adentro cada tipo de visita
 * y le pone una hora propia a una empleada de una UF; la guardia ve la hora antes de registrar el
 * ingreso y el puesto marca en rojo, arriba de todo y en los contadores, a quien la pasó.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const LIDIA = { email: 'lidia.toque.queda@example.com', name: 'Lidia Administradora' };
const PEDRO = { email: 'pedro.toque.queda@example.com', name: 'Pedro Garita' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/**
 * La hora propia de la empleada cae siempre en el futuro: dos horas después de ahora en la
 * Argentina, o las 12 si eso cae entre las 6 y las 11 (el toque de queda empieza entre las 12 y
 * las 5). Así ella nunca lo pasa durante el recorrido, corra a la hora que corra.
 */
const NILDA_CURFEW = (() => {
  const now = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    hourCycle: 'h23',
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(new Date());
  const hour = (Number(now) + 2) % 24;
  return hour > 5 && hour < 12 ? '12:00' : `${String(hour).padStart(2, '0')}:00`;
})();

let communityId: string;
let uf51: string;
let pedroId: string;
let lidia: { context: BrowserContext; page: Page };
let pedro: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  communityId = (await post('/communities', { name: 'Los Aromos del Toque' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Sur' });
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo;telefono',
      '51;Rosa Aromo;28555111;propietario;11 5555-5151',
      '51;Nilda Empleada;29555222;empleado;',
    ].join('\n'),
  });
  for (const [who, role] of [
    [LIDIA, 'community_admin'],
    [PEDRO, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
    if (who === PEDRO) pedroId = member.userId;
  }
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  uf51 = lots.find((l) => l.code === '51')!.id;
}

async function session(browser: Browser, email: string) {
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
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const inside = (page: Page) => page.getByRole('region', { name: /Adentro ahora/ });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  lidia = await session(browser, LIDIA.email);
  pedro = await session(browser, PEDRO.email);
});

test.afterAll(async () => {
  await lidia?.context.close();
  await pedro?.context.close();
});

test('la administración fija el toque de queda de los proveedores y de los empleados', async () => {
  const { page } = lidia;
  await nav(page).getByRole('link', { name: 'Reglas de acceso' }).click();
  const form = page.getByRole('form', { name: 'Reglas de acceso' });
  const curfew = form.getByRole('group', { name: 'Toque de queda' });
  await expect(curfew).toContainText('Corre hasta las 6 de la mañana.');
  await expect(curfew.getByLabel('Visitas', { exact: true })).toHaveValue('');
  await curfew.getByLabel('Proveedores y personal de obra').fill('20:00');
  await curfew.getByLabel('Empleados de las UF').fill('21:00');
  await shot(page, '01-reglas-toque-de-queda');
  await form.getByRole('button', { name: 'Guardar reglas' }).click();
  await expect(form.getByRole('status')).toHaveText(
    'Reglas guardadas. Rigen desde ahora, para lo que se registre de acá en adelante.',
  );
  await page.reload();
  const saved = page.getByRole('group', { name: 'Toque de queda' });
  await expect(saved.getByLabel('Proveedores y personal de obra')).toHaveValue('20:00');
  await expect(saved.getByLabel('Empleados de las UF')).toHaveValue('21:00');
  await expect(saved.getByLabel('Visitas', { exact: true })).toHaveValue('');

  await page.goto(`/b/${communityId}/auditoria?area=settings`);
  await expect(page.getByRole('row').filter({ hasText: 'Cambió las reglas de acceso del barrio' })).toContainText(
    'Toque de queda de los proveedores: de nada a 20:00',
  );
});

test('a la empleada de una UF le pone una hora propia, que se ve en la ficha de la UF', async () => {
  const { page } = lidia;
  await page.goto(`/b/${communityId}/padron/lotes/${uf51}`);
  await expect(page.getByRole('heading', { name: 'UF 51' })).toBeVisible();
  await page
    .getByRole('row', { name: /Nilda Empleada/ })
    .getByRole('button', { name: 'Corregir datos' })
    .click();
  const form = page.getByRole('form', { name: 'Corregir los datos de Nilda Empleada' });
  await form.getByLabel('Toque de queda propio').fill(NILDA_CURFEW);
  await shot(page, '02-hora-propia-en-el-padron');
  await form.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('row', { name: /Nilda Empleada/ })).toContainText(`Toque de queda ${NILDA_CURFEW}`);

  // A la propietaria no se le ofrece: un residente nunca tiene toque de queda.
  await page
    .getByRole('row', { name: /Rosa Aromo/ })
    .getByRole('button', { name: 'Corregir datos' })
    .click();
  await expect(
    page.getByRole('form', { name: 'Corregir los datos de Rosa Aromo' }).getByLabel('Toque de queda propio'),
  ).toHaveCount(0);
});

test('a una UF le pone una hora propia para sus visitas, y se la quita', async () => {
  const { page } = lidia;
  await page.goto(`/b/${communityId}/padron/lotes/${uf51}`);
  const form = page.getByRole('form', { name: 'Datos de la UF' });
  await form.getByLabel('Toque de queda de sus visitas').fill('21:30');
  await form.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(form.getByRole('status')).toHaveText('Cambios guardados');
  await expect(page.getByText('Toque de queda de sus visitas 21:30')).toBeVisible();
  await shot(page, '02b-hora-de-la-uf');
  await page.reload();
  await expect(form.getByLabel('Toque de queda de sus visitas')).toHaveValue('21:30');
  await form.getByLabel('Toque de queda de sus visitas').fill('');
  await form.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(form.getByRole('status')).toHaveText('Cambios guardados');
  await expect(page.getByText('Toque de queda de sus visitas 21:30')).toHaveCount(0);
});

test('la guardia ve la hora antes de registrar el ingreso de la empleada', async () => {
  const { page } = pedro;
  await nav(page).getByRole('link', { name: 'Puesto de guardia' }).click();
  await page.getByRole('button', { name: 'Tomar Garita Sur' }).click();
  await page.getByLabel('Quién entra o sale').fill('nilda');
  await page.getByLabel('Quién entra o sale').press('Enter');
  await page
    .getByRole('article')
    .filter({ hasText: 'Nilda Empleada' })
    .getByRole('button', { name: 'Registrar ingreso de Nilda Empleada' })
    .click();
  await expect(page.getByRole('heading', { name: 'Ingreso de Nilda Empleada' })).toBeVisible();
  // Manda su hora propia, no la de los empleados del barrio.
  await expect(page.getByText(`Toque de queda: ${NILDA_CURFEW}.`)).toBeVisible();
  await page.getByRole('button', { name: 'Registrar ingreso', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso registrado: Nilda Empleada, UF 51.' }),
  ).toBeVisible();
  // Según la hora a la que corre la prueba, ya puede haber empezado.
  await expect(inside(page).getByRole('listitem').filter({ hasText: 'Nilda Empleada' })).toContainText(
    `Toque de queda ${NILDA_CURFEW}`,
  );
});

test('quien pasó el toque de queda aparece arriba en rojo y en los contadores, hasta que sale', async () => {
  const { page } = pedro;
  // Un proveedor entró a la tarde y su toque de queda empezó hace 25 minutos. La API fija la hora
  // al entrar y no deja anotar en el pasado: ese ingreso se carga en la base como habría quedado.
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    await pool.query("select set_config('app.community_id', $1, false)", [communityId]);
    const shift = await pool.query<{ id: string; guard_post_id: string }>(
      'select id, guard_post_id from shifts where user_id = $1 and ended_at is null',
      [pedroId],
    );
    await pool.query(
      `with fresh as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id,
                              guard_user_id, method, category, full_name, lot_id, plate, vehicle, basis,
                              consultation_id, override_reason, curfew_at)
       select id, id, $1, 'entry', now() - interval '3 hours', $2, $3, $4, 'manual', 'provider', 'Ramón Proveedor', $5,
              'AF456GH', 'Camioneta Fiat blanca', 'registry', null, null, now() - interval '25 minutes'
         from fresh`,
      [communityId, shift.rows[0].id, shift.rows[0].guard_post_id, pedroId, uf51],
    );
  } finally {
    await pool.end();
  }

  // Para oír el pitido sin parlantes: cada tono que arranca se cuenta en la página.
  await pedro.context.addInitScript(() => {
    const counted = window as unknown as { tones: number };
    counted.tones = 0;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args: Parameters<OscillatorNode['start']>) {
      counted.tones += 1;
      return start.apply(this, args);
    };
  });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: /pas(ó|aron) el toque de queda/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { tones: number }).tones)).toBe(1);
  await expect(
    page.locator('dl[aria-label="Contadores del puesto"] > div').filter({ hasText: 'Toque de queda' }),
  ).toHaveClass(/alerta/);
  const ramon = inside(page).getByRole('listitem').filter({ hasText: 'Ramón Proveedor' });
  await expect(ramon).toHaveClass(/excedido/);
  await expect(ramon).toContainText('Pasó el toque de queda de las');
  await expect(ramon).toContainText(/hace 2[5-7] min/);
  // Quien pasó el toque de queda va primero en la lista.
  await expect(inside(page).getByRole('listitem').first()).toContainText('Ramón Proveedor');
  await shot(page, '03-paso-el-toque-de-queda');

  // Suena una sola vez por persona, aunque el puesto siga preguntando.
  await page.waitForTimeout(3500);
  expect(await page.evaluate(() => (window as unknown as { tones: number }).tones)).toBe(1);

  await ramon.getByRole('button', { name: 'Registrar salida de Ramón Proveedor' }).click();
  await expect(inside(page).getByRole('listitem').filter({ hasText: 'Ramón Proveedor' })).toHaveCount(0);
});

test('la administración ve en Reportes quién pasó el toque de queda y baja la planilla', async () => {
  const { page } = lidia;
  await page.goto(`/b/${communityId}/reportes`);
  await page.getByRole('navigation', { name: 'Reportes' }).getByRole('link', { name: 'Toque de queda' }).click();
  await expect(page.getByRole('status')).toHaveText('1 persona pasó el toque de queda en los últimos 7 días.');
  const row = page.locator('tbody tr').filter({ hasText: 'Ramón Proveedor' });
  await expect(row).toContainText('51');
  await expect(row).toContainText('AF456GH');
  await expect(row).toContainText(/2[5-7] min/);
  await shot(page, '04-reporte-toque-de-queda');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Descargar planilla' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^toque-de-queda_\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}\.csv$/);

  // En los totales figura en el día en que entró.
  await page.getByRole('navigation', { name: 'Reportes' }).getByRole('link', { name: 'Totales' }).click();
  const summary = page.getByLabel('Totales del período');
  await expect(summary.locator('div').filter({ hasText: 'Pasaron el toque de queda' }).getByRole('definition')).toHaveText('1');
});
