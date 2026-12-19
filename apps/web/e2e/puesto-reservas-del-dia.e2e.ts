import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { Pool } from 'pg';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL, E2E_OWNER_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Reservas del día en el puesto: con el turno abierto, la guardia ve qué espacios comunes están
 * reservados hoy, para qué UF y a qué hora, y si ya están en uso. Las de otro día y las canceladas
 * no aparecen.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const LIA = { email: 'lia.puesto.reservas@example.com', name: 'Lía Guardia' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Hoy en Argentina, más o menos días (AAAA-MM-DD). */
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );

let lia: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown, as = headers) => {
    const res = await api.post(path, { data, headers: as });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };
  const communityId = (await post('/communities', { name: 'Las Lomas de las Reservas' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Sur' });
  await post(`${base}/registry/import`, {
    csv: ['uf;nombre;documento;vinculo', '33;Rosa Reservante;28777111;propietario'].join('\n'),
  });
  const guard = await post(`${base}/members`, { email: LIA.email, fullName: LIA.name, role: 'guard' });
  await activate(base, guard.userId);
  const persons = await get(`${base}/persons?search=28777111`);
  const rosaEmail = 'rosa.puesto.reservas@example.com';
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: rosaEmail });
  await activate(base, access.userId);
  const rosa = { Authorization: `Bearer ${await apiToken(api, { email: rosaEmail, password: PASSWORD })}` };

  const space = (name: string) => post(`${base}/amenities`, { name, opensAt: '08:00', closesAt: '23:30' });
  const sum = await space('SUM');
  const court = await space('Cancha de pádel');
  const grill = await space('Parrilla del lago');
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  const lotId = lots.find((l) => l.code === '33')!.id;

  // Una reserva de mañana, hecha desde el portal como la haría Rosa: no es de hoy.
  await post(`${base}/amenities/${sum.id}/bookings`, { lotId, date: day(1), from: '18:00', until: '20:00' }, rosa);

  // Las de hoy se cargan en la base a la hora de ahora, así una está en uso a cualquier hora del
  // día; la API solo deja reservar horarios que todavía no empezaron.
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    await pool.query("select set_config('app.community_id', $1, false)", [communityId]);
    const insert = (amenityId: string, note: string | null, cancelled: boolean) =>
      pool.query(
        `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, note, booked_by,
                                       booked_by_person_id, booked_by_name, cancelled_at, cancelled_by,
                                       cancelled_by_name)
         values ($1, $2, $3, now() - interval '15 minutes', now() + interval '45 minutes', $4, $5, $6,
                 'Rosa Reservante', case when $7 then now() end, case when $7 then $5::uuid end,
                 case when $7 then 'Rosa Reservante' end)`,
        [communityId, amenityId, lotId, note, access.userId, persons[0].id, cancelled],
      );
    await insert(court.id, 'Traen su propia red', false);
    await insert(grill.id, null, true);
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

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  lia = await session(browser, LIA.email);
});

test.afterAll(async () => {
  await lia?.context.close();
});

test('con el turno abierto, la guardia ve las reservas de hoy y cuál está en uso', async () => {
  const { page } = lia;
  await nav(page).getByRole('link', { name: 'Puesto de guardia' }).click();
  await page.getByRole('button', { name: 'Tomar Garita Sur' }).click();
  await expect(page.getByRole('heading', { name: 'Garita Sur', level: 1 })).toBeVisible();

  const section = page.getByRole('region', { name: /Reservas de hoy/ });
  await expect(section.getByRole('heading')).toContainText('Reservas de hoy');
  const court = section.getByRole('listitem', { name: 'Reserva de Cancha de pádel, UF 33' });
  await expect(court).toContainText('UF 33, reservó Rosa Reservante');
  await expect(court).toContainText('Traen su propia red');
  await expect(court).toContainText('En uso');
  await shot(page, '01-reservas-de-hoy-en-el-puesto');
});

test('la de mañana y la cancelada no aparecen', async () => {
  const section = lia.page.getByRole('region', { name: /Reservas de hoy/ });
  await expect(section.getByRole('listitem')).toHaveCount(1);
  await expect(section).not.toContainText('SUM');
  await expect(section).not.toContainText('Parrilla del lago');
});
