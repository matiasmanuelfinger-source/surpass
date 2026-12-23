import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de los reportes de rechazos, permanencias excedidas y totales. La guardia trabaja por
 * la API: una visita que la UF rechaza, una persona de la lista de bloqueo que quiere entrar, un
 * delivery que se quedó de más y movimientos en dos puestos. La
 * administradora lee los tres reportes y descarga sus planillas en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const LUZ = { name: 'Luz Guardia', email: 'luz.totales@example.com' };
const NOE = { name: 'Noe Guardia', email: 'noe.totales@example.com' };
const IRMA = { name: 'Irma Administradora', email: 'irma.totales@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

let communityId = '';
let irma: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const tabs = (page: Page) => page.getByRole('navigation', { name: 'Reportes' });
const rows = (page: Page) => page.locator('tbody tr');

async function seed(api: APIRequestContext) {
  const as = (token: string) => {
    const headers = { Authorization: `Bearer ${token}` };
    return {
      post: async (path: string, data: unknown, status?: number) => {
        const res = await api.post(path, { data, headers });
        if (status) expect(res.status(), `${path}: ${await res.text()}`).toBe(status);
        else expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
        return res.json();
      },
      get: async (path: string) => {
        const res = await api.get(path, { headers });
        expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
        return res.json();
      },
    };
  };

  const platform = as(await apiToken(api, SUPER_ADMIN));
  communityId = (await platform.post('/communities', { name: 'Lomas de los Totales' })).id;
  const base = `/communities/${communityId}`;
  const gate = await platform.post(`${base}/gates`, { name: 'Acceso principal' });
  const north = await platform.post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto Norte' });
  const south = await platform.post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto Sur' });
  await platform.post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo',
      '12;Olga Paz;30.123.456;propietario',
      '15;Raúl Díaz;28999888;propietario',
    ].join('\n'),
  });
  for (const [who, role] of [
    [LUZ, 'guard'],
    [NOE, 'guard'],
    [IRMA, 'community_admin'],
  ] as const) {
    const member = await platform.post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await platform.post(`${base}/members/${member.userId}/activation-link`, {});
    await platform.post('/auth/activate', { token: link.token, password: PASSWORD });
  }
  const lots = (await platform.get(`${base}/lots`)) as { id: string; code: string }[];
  const persons = (await platform.get(`${base}/persons`)) as { id: string; fullName: string }[];
  const lot = (code: string) => lots.find((l) => l.code === code)!.id;
  const person = (name: string) => persons.find((p) => p.fullName === name)!.id;

  // La administración bloquea a alguien por su documento.
  await platform.post(`${base}/blocks`, {
    fullName: 'Bruno Vetado',
    documentNumber: '20999888',
    reason: 'Rompió la barrera',
  });

  // Luz, en el puesto Norte: una visita entra, otra la rechaza la UF 12 y el bloqueado no pasa.
  const luz = as(await apiToken(api, { email: LUZ.email, password: PASSWORD }));
  await luz.post(`${base}/shifts`, { guardPostId: north.id });
  const visit = await luz.post(`${base}/movements/entries`, {
    visitor: { fullName: 'Marta Visita', documentNumber: '27111222' },
    lotId: lot('12'),
    approval: { answeredByPersonId: person('Olga Paz') },
  });
  await luz.post(`${base}/movements/exits`, { entryId: visit.id });
  await luz.post(`${base}/rejections`, {
    visitor: { fullName: 'Ramiro Insistente', documentNumber: '33444555' },
    lotId: lot('12'),
    answeredByPersonId: person('Olga Paz'),
  });
  await luz.post(
    `${base}/movements/entries`,
    {
      visitor: { fullName: 'Bruno Vetado', documentNumber: '20999888' },
      lotId: lot('15'),
      approval: { answeredByPersonId: person('Raúl Díaz') },
    },
    409,
  );

  // Noe tuvo el turno de la mañana en el puesto Sur: un delivery entró hace tres horas y salió
  // hace una, con 60 minutos de permanencia máxima. La API no deja anotar en el pasado, así que
  // ese turno y sus movimientos se cargan en la base, como habrían quedado.
  const noe = (await platform.get(`${base}/members`)) as { userId: string; email: string }[];
  const noeId = noe.find((m) => m.email === NOE.email)!.userId;
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    // Las tablas del barrio tienen seguridad por fila: se trabaja dentro de este barrio.
    await pool.query("select set_config('app.community_id', $1, false)", [communityId]);
    const shift = await pool.query<{ id: string }>(
      `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
       values ($1, $2, $3, now() - interval '4 hours', now() - interval '30 minutes') returning id`,
      [communityId, south.id, noeId],
    );
    await pool.query(
      `with ids as (select gen_random_uuid() as entry_id, gen_random_uuid() as exit_id),
       entrada as (
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id,
                                guard_user_id, method, category, full_name, lot_id, basis, max_stay_minutes)
         select entry_id, entry_id, $1, 'entry', now() - interval '3 hours', $2, $3, $4, 'manual', 'delivery',
                'Darío Reparto', $5, 'registry', 60 from ids
         returning id)
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id,
                              guard_user_id, method, category, full_name, lot_id, entry_origin_id)
       select exit_id, exit_id, $1, 'exit', now() - interval '1 hour', $2, $3, $4, 'manual', 'delivery',
              'Darío Reparto', $5, entrada.id from ids, entrada`,
      [communityId, shift.rows[0].id, south.id, noeId, lot('15')],
    );
  } finally {
    await pool.end();
  }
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

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  irma = await session(browser, IRMA.email);
});

test.afterAll(async () => {
  await irma.context.close();
});

test('los reportes tienen una pestaña para cada uno, empezando por movimientos', async () => {
  const { page } = irma;
  await page.goto(`/b/${communityId}/reportes`);
  await expect(tabs(page).getByRole('link')).toHaveText([
    'Movimientos',
    'Rechazos',
    'Permanencias excedidas',
    'Toque de queda',
    'Totales',
  ]);
  await expect(tabs(page).getByRole('link', { name: 'Movimientos' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('status')).toHaveText('4 movimientos en los últimos 7 días.');
});

test('rechazos: la visita que rechazó la UF y el bloqueado que quiso entrar', async () => {
  const { page } = irma;
  await tabs(page).getByRole('link', { name: 'Rechazos' }).click();
  await expect(tabs(page).getByRole('link', { name: 'Rechazos' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('status')).toHaveText('2 rechazos en los últimos 7 días.');
  await expect(rows(page)).toHaveCount(2);
  const blocked = rows(page).first();
  await expect(blocked).toContainText('Bruno Vetado');
  await expect(blocked).toContainText('20.999.888');
  await expect(blocked).toContainText('Lista de bloqueo');
  await expect(blocked).toContainText('Rompió la barrera');
  await expect(blocked).toContainText('Puesto Norte');
  await expect(blocked).toContainText('Luz Guardia');
  const rejected = rows(page).nth(1);
  await expect(rejected).toContainText('Ramiro Insistente');
  await expect(rejected).toContainText('Rechazó Olga Paz por teléfono');
  await shot(page, '01-reporte-rechazos');

  const filter = page.getByRole('form', { name: 'Buscar rechazos' });
  await filter.getByLabel('UF').fill('12');
  await Promise.all([page.waitForURL(/lote=12/), filter.getByRole('button', { name: 'Buscar' }).click()]);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('Ramiro Insistente');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Descargar planilla' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^rechazos_\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = (await readFile((await download.path())!, 'utf8'))
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n');
  expect(lines[0]).toBe('Fecha;Hora;Motivo;Nombre;Documento;UF;Detalle;Guardia;Puesto');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain(
    ';Rechazó la UF;Ramiro Insistente;33444555;12;Rechazó Olga Paz por teléfono;Luz Guardia;Puesto Norte',
  );
});

test('permanencias: el delivery que se quedó una hora de más', async () => {
  const { page } = irma;
  await tabs(page).getByRole('link', { name: 'Permanencias excedidas' }).click();
  await expect(page.getByRole('status')).toHaveText('1 permanencia excedida en los últimos 7 días.');
  const row = rows(page).first();
  await expect(row).toContainText('Darío Reparto');
  await expect(row).toContainText('Delivery');
  await expect(row).toContainText('15');
  await expect(row).toContainText('1 h');
  await expect(row).toContainText('Puesto Sur');
  await shot(page, '02-reporte-permanencias');
});

test('totales: por día, por puesto y por tipo, con su planilla', async () => {
  const { page } = irma;
  await tabs(page).getByRole('link', { name: 'Totales' }).click();
  const summary = page.getByRole('definition');
  await expect(page.getByLabel('Totales del período')).toBeVisible();
  await expect(summary).toHaveText(['2', '2', '1', '1', '1', '0']);
  // Siete días, del más viejo al de hoy.
  const days = page.getByRole('region', { name: 'Por día' }).locator('tbody tr');
  await expect(days).toHaveCount(7);
  const posts = page.getByRole('region', { name: 'Por puesto' }).locator('tbody tr');
  await expect(posts).toHaveText([/Puesto Norte\s*1\s*1/, /Puesto Sur\s*1\s*1/]);
  const kinds = page.getByRole('region', { name: 'Ingresos por tipo' }).locator('tbody tr');
  // Empatados, por orden alfabético de tipo.
  await expect(kinds).toHaveText([/Delivery\s*1/, /Visita\s*1/]);
  await shot(page, '03-reporte-totales');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Descargar planilla' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^totales_.*\.csv$/);
  const lines = (await readFile((await download.path())!, 'utf8'))
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n');
  expect(lines[0]).toBe('Día;Ingresos;Egresos;Rechazos;Frenados por bloqueo;Permanencias excedidas;Pasaron el toque de queda');
  expect(lines).toHaveLength(9);
  expect(lines.at(-1)).toBe('Total;2;2;1;1;1;0');
});

test('un período al revés se explica y no rompe la pantalla', async () => {
  const { page } = irma;
  await page.goto(`/b/${communityId}/reportes/totales?desde=2026-12-10&hasta=2026-12-01`);
  await expect(page.locator('p.aviso.error')).toHaveText(
    'No se pudo buscar con esas fechas. El período está al revés.',
  );
  await expect(tabs(page)).toBeVisible();
});

test('al cambiar de pestaña se conserva el período elegido', async () => {
  const { page } = irma;
  await page.goto(`/b/${communityId}/reportes/rechazos?desde=2021-01-01&hasta=2021-01-31`);
  await expect(page.getByText('No hubo rechazos en el período elegido')).toBeVisible();
  await tabs(page).getByRole('link', { name: 'Totales' }).click();
  await expect(page).toHaveURL(/totales\?desde=2021-01-01&hasta=2021-01-31/);
  await expect(page.getByRole('status')).toHaveText('Del 01/01/2021 al 31/01/2021.');
});

test('la descarga queda en la auditoría', async () => {
  const { page } = irma;
  await page.goto(`/b/${communityId}/auditoria`);
  await expect(page.locator('tbody tr').filter({ hasText: 'Descargó la planilla de un reporte' })).toHaveCount(2);
});
