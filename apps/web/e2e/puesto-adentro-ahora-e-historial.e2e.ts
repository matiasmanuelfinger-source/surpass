import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';
import { fromHome } from './menu';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * «Adentro ahora» con filtros y planilla, y el historial de visitas de una persona. La guardia
 * trabaja por la API: una visita que vino dos veces (una la rechazaron), una empleada, un
 * proveedor en camioneta y un delivery que se pasó de su permanencia. La guardia filtra y baja la
 * planilla en su puesto; la administradora entra al historial desde el inicio y desde Movimientos.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const LUZ = { name: 'Luz Guardia', email: 'luz.adentro@example.com' };
const IRMA = { name: 'Irma Administradora', email: 'irma.adentro@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;

let communityId = '';
let luz: { context: BrowserContext; page: Page };
let irma: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function seed(api: APIRequestContext) {
  const as = (token: string) => {
    const headers = { Authorization: `Bearer ${token}` };
    return {
      post: async (path: string, data: unknown) => {
        const res = await api.post(path, { data, headers });
        expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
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
  communityId = (await platform.post('/communities', { name: 'Los Ceibos de Adentro' })).id;
  const base = `/communities/${communityId}`;
  const gate = await platform.post(`${base}/gates`, { name: 'Acceso principal' });
  const post = await platform.post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto Uno' });
  await platform.post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo',
      '12;Olga Paz;30.123.456;propietario',
      '15;Raúl Díaz;28999888;propietario',
      '12;Marta Gómez;27111222;empleado',
      '15;Pedro Plomero;25333444;proveedor',
    ].join('\n'),
  });
  for (const [who, role] of [
    [LUZ, 'guard'],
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

  const guard = as(await apiToken(api, { email: LUZ.email, password: PASSWORD }));
  const shift = await guard.post(`${base}/shifts`, { guardPostId: post.id });
  // José vino en auto a la UF 12 y se fue; al volver, la 12 no lo dejó pasar y entró a la 15.
  const first = await guard.post(`${base}/movements/entries`, {
    visitor: { fullName: 'José Pérez', documentNumber: '31222333' },
    lotId: lot('12'),
    plate: 'AB123CD',
    approval: { answeredByPersonId: person('Olga Paz') },
  });
  await guard.post(`${base}/movements/exits`, { entryId: first.id });
  await guard.post(`${base}/rejections`, {
    visitor: { fullName: 'José Pérez', documentNumber: '31222333' },
    lotId: lot('12'),
    answeredByPersonId: person('Olga Paz'),
  });
  await guard.post(`${base}/movements/entries`, {
    visitor: { fullName: 'José Pérez', documentNumber: '31222333' },
    lotId: lot('15'),
    approval: { answeredByPersonId: person('Raúl Díaz') },
  });
  await guard.post(`${base}/movements/entries`, { personId: person('Marta Gómez'), lotId: lot('12') });
  await guard.post(`${base}/movements/entries`, {
    personId: person('Pedro Plomero'),
    lotId: lot('15'),
    plate: 'AC999ZZ',
    vehicle: 'Fiat Fiorino blanca',
  });

  // Un delivery que entró hace tres horas con una hora de permanencia: la API no deja anotar en el
  // pasado, así que se carga en la base como habría quedado.
  const members = (await platform.get(`${base}/members`)) as { userId: string; email: string }[];
  const luzId = members.find((m) => m.email === LUZ.email)!.userId;
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    await pool.query("select set_config('app.community_id', $1, false)", [communityId]);
    await pool.query(
      `with ids as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id,
                              guard_user_id, method, category, full_name, lot_id, basis, max_stay_minutes)
       select id, id, $1, 'entry', now() - interval '3 hours', $2, $3, $4, 'manual', 'delivery',
              'Darío Reparto', $5, 'registry', 60 from ids`,
      [communityId, shift.id, post.id, luzId, lot('12')],
    );
  } finally {
    await pool.end();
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

const insideList = (page: Page) => page.getByRole('list', { name: 'Quienes están adentro' });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  luz = await session(browser, LUZ.email);
  irma = await session(browser, IRMA.email);
});

test.afterAll(async () => {
  await luz?.context.close();
  await irma?.context.close();
});

test('en el puesto, la guardia busca adentro por nombre, documento, patente o UF', async () => {
  const { page } = luz;
  await page.goto(`/b/${communityId}/guardia`);
  await expect(insideList(page).getByRole('listitem')).toHaveCount(4);
  const search = page.getByLabel('Buscar adentro');
  await search.fill('perez');
  await expect(insideList(page).getByRole('listitem')).toHaveCount(1);
  await expect(insideList(page)).toContainText('José Pérez');
  await expect(page.getByRole('status').filter({ hasText: 'Se ve 1 de 4.' })).toBeVisible();
  await search.fill('ac 999');
  await expect(insideList(page)).toContainText('Pedro Plomero');
  await search.fill('12');
  await expect(insideList(page).getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Ver todos' }).click();
  await expect(search).toHaveValue('');
  await expect(insideList(page).getByRole('listitem')).toHaveCount(4);
});

test('elige un tipo o solo a quienes se pasaron', async () => {
  const { page } = luz;
  await page.getByLabel('Tipo de ingreso').selectOption({ label: 'Empleado' });
  await expect(insideList(page).getByRole('listitem')).toHaveCount(1);
  await expect(insideList(page)).toContainText('Marta Gómez');
  await page.getByLabel('Tipo de ingreso').selectOption({ label: 'Todos los tipos' });
  await page.getByLabel('Solo excedidos (1)').check();
  await expect(insideList(page).getByRole('listitem')).toHaveCount(1);
  await expect(insideList(page)).toContainText('Darío Reparto');
  await shot(page, '01-adentro-solo-excedidos');
  await page.getByLabel('Solo excedidos (1)').uncheck();
});

test('baja la planilla de quienes están adentro', async () => {
  const { page } = luz;
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Descargar planilla' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^adentro_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.csv$/);
  const lines = (await readFile((await download.path())!, 'utf8')).replace(/^\uFEFF/, '').trim().split('\r\n');
  expect(lines[0]).toContain('Fecha;Hora;Tipo;Nombre;Documento;UF;Patente');
  expect(lines).toHaveLength(5);
  expect(lines.find((line) => line.includes('Pedro Plomero'))).toContain('15;AC999ZZ;Fiat Fiorino blanca');
  expect(lines.find((line) => line.includes('Darío Reparto'))).toMatch(/;Sí;/);
});

test('la administradora entra al historial de una visita desde el inicio', async () => {
  const { page } = irma;
  await expect(page.getByRole('heading', { level: 1, name: /^(Hola, |Hoy en )/ })).toBeVisible();
  await expect(insideList(page).getByRole('listitem')).toHaveCount(4);
  await page.getByRole('link', { name: 'Historial de visitas de José Pérez' }).click();
  await expect(page.getByRole('heading', { name: 'Historial de visitas', level: 1 })).toBeVisible();
  const summary = page.getByRole('region', { name: 'Resumen de visitas' });
  await expect(summary).toContainText('José Pérez (DNI 31.222.333)');
  await expect(summary).toContainText('Vino2 veces');
  await expect(summary).toContainText('No la dejaron pasar1 vez');
  await expect(summary).toContainText('A qué UF: UF 12 (1 vez), UF 15 (1 vez).');
  await expect(summary.getByRole('link', { name: 'AB123CD' })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Veces que no la dejaron pasar' })).toContainText(
    'la UF 12 no la autorizó (respondió Olga Paz)',
  );
  await shot(page, '02-historial-de-visitas');
});

test('desde un vehículo del historial se ve quiénes vinieron en él', async () => {
  const { page } = irma;
  await page.getByRole('region', { name: 'Resumen de visitas' }).getByRole('link', { name: 'AB123CD' }).click();
  await expect(page.getByRole('region', { name: 'Resumen de visitas' })).toContainText('la patente AB123CD');
  await expect(page.getByRole('region', { name: 'Resumen de visitas' })).toContainText('Vino1 vez');
  await expect(page.getByLabel('Patente')).toHaveValue('AB123CD');
});

test('desde Movimientos busca el historial por documento, y avisa si nunca vino', async () => {
  const { page } = irma;
  await page.goto(`/b/${communityId}/inicio`);
  await fromHome(page, 'Movimientos');
  await page.locator('tbody').getByRole('link', { name: 'Marta Gómez' }).first().click();
  await expect(page.getByRole('region', { name: 'Resumen de visitas' })).toContainText('Marta Gómez (DNI 27.111.222)');
  await expect(page.getByRole('region', { name: 'Resumen de visitas' })).not.toContainText('Vehículos');

  await page.getByLabel('Documento').fill('99.888.777');
  await page.getByRole('button', { name: 'Ver el historial' }).click();
  await expect(page.getByText('No hay visitas registradas')).toBeVisible();
  await expect(page.getByText('Nadie con el DNI 99.888.777 entró al barrio.')).toBeVisible();
});
