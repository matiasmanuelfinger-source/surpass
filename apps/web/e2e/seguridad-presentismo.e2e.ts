import { readFile } from 'node:fs/promises';
import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { openNew } from './menu';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Presentismo: la jefa de seguridad carga el cuadrante de la guardia. Un guardia llega tarde,
 * otra no viene, el rondín toma turno desde Mi ronda y otro guardia abre un turno que no estaba
 * en el cuadrante. La jefa ve cómo se cumplió cada turno, descarga la planilla y quita un turno.
 *
 * Los horarios se arman alrededor de la hora en que corre la prueba, en hora de Argentina.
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
const JANA = { name: 'Jana Jefa', email: 'jana.presentismo@example.com', role: 'security_chief' };
const GAEL = { name: 'Gael Guardia', email: 'gael.presentismo@example.com', role: 'guard' };
const NORA = { name: 'Nora Noche', email: 'nora.presentismo@example.com', role: 'guard' };
const RUFO = { name: 'Rufo Rondín', email: 'rufo.presentismo@example.com', role: 'patrol_guard' };
const TITO = { name: 'Tito Suplente', email: 'tito.presentismo@example.com', role: 'guard' };

const TZ = 'America/Argentina/Buenos_Aires';
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** Día y hora de Argentina a tantos minutos de ahora. */
const at = (minutes: number) => {
  const when = new Date(Date.now() + minutes * 60_000);
  return { date: dateFormat.format(when), time: timeFormat.format(when) };
};
const shown = (date: string) => date.split('-').reverse().join('/');

let communityId: string;
let jana: { context: BrowserContext; page: Page };
let rufo: { context: BrowserContext; page: Page };
const others: BrowserContext[] = [];

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Los Ceibos del Turno' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso principal' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 1' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita 2' });
  for (const who of [JANA, GAEL, NORA, RUFO, TITO]) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role: who.role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: TZ });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const slotRow = (page: Page, name: string, status: string | RegExp) =>
  page.getByRole('row').filter({ hasText: name }).filter({ hasText: status });

async function addSlot(
  page: Page,
  slot: { person: string; post: string; date: string; from: string; until: string },
  expected: string | null,
) {
  const form = page.getByRole('form', { name: 'Cargar un turno' });
  await form.getByLabel('Persona').selectOption({ label: slot.person });
  await form.getByLabel('Puesto').selectOption({ label: slot.post });
  await form.getByLabel('Día').fill(slot.date);
  await form.getByLabel('Desde').fill(slot.from);
  await form.getByLabel('Hasta').fill(slot.until);
  await form.getByRole('button', { name: 'Cargar turno' }).click();
  if (expected) await expect(page.getByRole('status')).toContainText(expected);
}

// El período que se mira: de ayer a pasado mañana, para que entren los turnos de la prueba.
const range = () => `?desde=${at(-24 * 60).date}&hasta=${at(48 * 60).date}`;

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  jana = await session(browser, JANA.email);
  await expect(jana.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await jana?.context.close();
  await rufo?.context.close();
  for (const context of others) await context.close();
});

test('la jefa de seguridad carga el cuadrante de la guardia', async () => {
  const { page } = jana;
  await nav(page).getByRole('link', { name: 'Presentismo' }).click();
  await expect(page.getByRole('heading', { name: 'Presentismo', level: 1 })).toBeVisible();
  await expect(page.getByText(/No hay turnos del/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Descargar planilla' })).toHaveCount(0);

  const person = page.getByRole('form', { name: 'Cargar un turno' }).getByLabel('Persona').getByRole('option');
  await expect(person).toHaveText([
    'Elegí a quién',
    'Gael Guardia (Guardia)',
    'Jana Jefa (Jefe de seguridad)',
    'Nora Noche (Guardia)',
    'Rufo Rondín (Rondín)',
    'Tito Suplente (Guardia)',
  ]);

  const gael = { start: at(-120), end: at(360) };
  await addSlot(
    page,
    {
      person: 'Gael Guardia (Guardia)',
      post: 'Garita 1 (Acceso principal)',
      date: gael.start.date,
      from: gael.start.time,
      until: gael.end.time,
    },
    `Cargaste a Gael Guardia el ${shown(gael.start.date)} de ${gael.start.time} a ${gael.end.time} en Garita 1.`,
  );
  const nora = { start: at(-60), end: at(420) };
  await addSlot(
    page,
    {
      person: 'Nora Noche (Guardia)',
      post: 'Garita 2 (Acceso principal)',
      date: nora.start.date,
      from: nora.start.time,
      until: nora.end.time,
    },
    'Cargaste a Nora Noche',
  );
  const rufoSlot = { start: at(-5), end: at(235) };
  await addSlot(
    page,
    {
      person: 'Rufo Rondín (Rondín)',
      post: 'Sin puesto (rondín)',
      date: rufoSlot.start.date,
      from: rufoSlot.start.time,
      until: rufoSlot.end.time,
    },
    'sin puesto.',
  );
  const later = at(36 * 60).date;
  await addSlot(
    page,
    { person: 'Nora Noche (Guardia)', post: 'Garita 2 (Acceso principal)', date: later, from: '08:00', until: '16:00' },
    `Cargaste a Nora Noche el ${shown(later)} de 08:00 a 16:00 en Garita 2.`,
  );

  // A la misma persona no se le cargan dos turnos que se pisen.
  await addSlot(
    page,
    {
      person: 'Gael Guardia (Guardia)',
      post: 'Garita 2 (Acceso principal)',
      date: gael.start.date,
      from: gael.start.time,
      until: gael.end.time,
    },
    null,
  );
  await expect(
    page.getByRole('alert').filter({ hasText: 'Esa persona ya tiene un turno en ese horario.' }),
  ).toBeVisible();
  await shot(page, '01-cuadrante-cargado');
});

test('la guardia toma sus puestos y el rondín toma turno desde Mi ronda', async ({ browser }) => {
  for (const [who, post] of [
    [GAEL, 'Garita 1'],
    [TITO, 'Garita 2'],
  ] as const) {
    const guard = await session(browser, who.email);
    others.push(guard.context);
    await expect(guard.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
    await guard.page.getByRole('button', { name: `Tomar ${post}` }).click();
    await expect(guard.page.getByRole('heading', { name: post, level: 1 })).toBeVisible();
  }

  rufo = await session(browser, RUFO.email);
  const { page } = rufo;
  await expect(page.getByRole('heading', { name: 'Mi ronda', level: 1 })).toBeVisible();
  const card = page.getByRole('region', { name: 'Mi turno' });
  await card.getByLabel('Puesto').selectOption({ label: 'Garita 1 (Acceso principal)' });
  await card.getByRole('button', { name: 'Tomar turno' }).click();
  await expect(card.getByRole('status')).toContainText('Tomaste el turno en Garita 1');
  await expect(card).toContainText('Estás de turno en Garita 1');
  await shot(page, '02-rondin-de-turno');
});

test('la jefa ve quién llegó tarde, quién faltó y quién está, y baja la planilla', async () => {
  const { page } = jana;
  await page.goto(`/b/${communityId}/presentismo${range()}`);
  await expect(page.getByRole('heading', { name: 'Presentismo', level: 1 })).toBeVisible();

  const gael = slotRow(page, 'Gael Guardia', /Llegó tarde \(1[12]\d min\)/);
  await expect(gael).toHaveCount(1);
  await expect(gael).toContainText('Garita 1');
  await expect(gael).toContainText('Sigue de turno');
  await expect(slotRow(page, 'Nora Noche', 'Faltó')).toHaveCount(1);
  await expect(slotRow(page, 'Nora Noche', 'Por venir')).toHaveCount(1);
  const rufoRow = slotRow(page, 'Rufo Rondín', 'En el puesto');
  await expect(rufoRow).toContainText('Sin puesto');

  const outside = page.getByRole('region', { name: 'Turnos fuera del cuadrante' });
  await expect(outside.getByRole('row').filter({ hasText: 'Tito Suplente' })).toContainText('Garita 2');
  await expect(page.getByText(/4 turnos en el cuadrante, 1 falta, 1 llegada tarde/)).toBeVisible();
  await shot(page, '03-presentismo');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Descargar planilla' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^presentismo_\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = (await readFile(await download.path(), 'utf8'))
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n');
  expect(lines[0]).toBe('Día;Persona;Puesto;Desde;Hasta;Llegó;Se fue;Horas trabajadas;Estado');
  expect(lines).toHaveLength(5);
  expect(lines.filter((line) => line.includes(';Nora Noche;Garita 2;') && line.endsWith(';Faltó'))).toHaveLength(1);
  expect(
    lines.filter((line) => line.includes(';Rufo Rondín;Sin puesto;') && line.endsWith(';En el puesto')),
  ).toHaveLength(1);
});

test('la jefa quita un turno del cuadrante', async () => {
  const { page } = jana;
  const row = slotRow(page, 'Nora Noche', 'Por venir');
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Quitar del cuadrante' }).click();
  await row.getByRole('button', { name: 'Sí, quitar a Nora Noche' }).click();
  await expect(page.getByRole('status')).toContainText('Quitaste del cuadrante el turno de Nora Noche');
  await expect(slotRow(page, 'Nora Noche', 'Por venir')).toHaveCount(0);
  await expect(slotRow(page, 'Nora Noche', 'Faltó')).toHaveCount(1);
});

test('el rondín cierra su turno al irse, y con él su sesión', async () => {
  const { page } = rufo;
  const card = page.getByRole('region', { name: 'Mi turno' });
  await card.getByRole('button', { name: 'Cerrar mi turno' }).click();
  await card.getByRole('button', { name: 'Sí, cerrar mi turno y salir' }).click();
  await expect(page).toHaveURL(/\/ingresar\?cerrado=turno$/);
  await expect(page.getByRole('status')).toContainText('Cerraste tu turno y tu sesión');

  await jana.page.reload();
  const row = slotRow(jana.page, 'Rufo Rondín', /Presente|Se fue antes/);
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText('Sigue de turno');
});

test('la jefa repite la semana del cuadrante y lo ya cargado no se pisa', async () => {
  const { page } = jana;
  const form = page.getByRole('form', { name: 'Repetir una semana' });
  await form.getByLabel('Semana que empieza el').fill(at(-24 * 60).date);
  await form.getByLabel('Copiarla a').selectOption({ label: 'la semana siguiente' });
  await form.getByRole('button', { name: 'Copiar la semana' }).click();
  await expect(page.getByRole('status')).toContainText('Se cargaron 3 turnos en la semana siguiente.');
  await shot(page, '05-semana-copiada');

  await form.getByRole('button', { name: 'Copiar la semana' }).click();
  await expect(page.getByRole('status')).toContainText('Se cargaron 0 turnos en la semana siguiente. 3 no se copiaron');
  const skipped = form.getByRole('list', { name: 'Turnos que no se copiaron' }).getByRole('listitem');
  await expect(skipped).toHaveCount(3);
  await expect(skipped.first()).toContainText('Ya tiene un turno en ese horario.');
});

test('la jefa carga la licencia de quien faltó, le pasa el turno a un suplente y un franco frena turnos', async () => {
  const { page } = jana;
  const today = at(-60).date;
  const section = page.getByRole('region', { name: 'Francos y licencias' });
  await expect(section).toContainText('Nadie tiene franco ni licencia');
  await expect(slotRow(page, 'Nora Noche', 'Faltó')).toHaveCount(1);

  await openNew(page, 'Cargar un franco o una licencia');
  const form = page.getByRole('form', { name: 'Cargar un franco o una licencia' });
  await form.getByLabel('Persona').selectOption({ label: 'Nora Noche' });
  await form.getByLabel('Qué es').selectOption({ label: 'Enfermedad' });
  await form.getByLabel('Desde el día').fill(today);
  await form.getByLabel('Hasta el día').fill(today);
  await form.getByLabel('Nota (opcional)').fill('Avisó a la mañana');
  await form.getByRole('button', { name: 'Cargar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(`Cargaste enfermedad a Nora Noche el ${shown(today)}.`);
  const list = section.getByRole('list', { name: 'Francos y licencias del período' });
  await expect(list).toContainText(`Nora Noche: Enfermedad el ${shown(today)} (Avisó a la mañana)`);
  // Ya no cuenta como falta: figura con su licencia.
  await expect(slotRow(page, 'Nora Noche', 'Faltó')).toHaveCount(0);
  const sick = slotRow(page, 'Nora Noche', 'Enfermedad');
  await expect(sick).toHaveCount(1);

  // El turno se pasa a un suplente: el de Nora se quita y el nuevo dice a quién cubre.
  await sick.locator('summary').click();
  await sick.getByLabel('Pasar el turno a').selectOption({ label: 'Tito Suplente' });
  await sick.getByRole('button', { name: 'Pasar el turno' }).click();
  await expect(page.getByRole('status')).toContainText(`Pasaste el turno de Nora Noche del ${shown(today)} a Tito Suplente.`);
  await expect(slotRow(page, 'Nora Noche', 'Enfermedad')).toHaveCount(0);
  await expect(slotRow(page, 'Tito Suplente', 'Reemplaza a Nora Noche')).toHaveCount(1);
  await shot(page, '06-licencia-y-reemplazo');

  // Con franco, ese día no se le cargan turnos.
  const later = at(36 * 60).date;
  await openNew(page, 'Cargar un franco o una licencia');
  await form.getByLabel('Persona').selectOption({ label: 'Gael Guardia' });
  await form.getByLabel('Qué es').selectOption({ label: 'Franco' });
  await form.getByLabel('Desde el día').fill(later);
  await form.getByLabel('Hasta el día').fill(later);
  await form.getByRole('button', { name: 'Cargar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(`Cargaste franco a Gael Guardia el ${shown(later)}.`);
  await addSlot(
    page,
    { person: 'Gael Guardia (Guardia)', post: 'Garita 1 (Acceso principal)', date: later, from: '08:00', until: '16:00' },
    null,
  );
  await expect(page.getByRole('alert').filter({ hasText: 'Esa persona tiene franco ese día.' })).toBeVisible();

  const franco = list.getByRole('listitem').filter({ hasText: 'Gael Guardia' });
  await franco.getByRole('button', { name: 'Quitar' }).click();
  await franco.getByRole('button', { name: 'Sí, quitar franco de Gael Guardia' }).click();
  await expect(page.getByRole('status')).toContainText('Quitaste franco de Gael Guardia.');
  await expect(list.getByRole('listitem').filter({ hasText: 'Gael Guardia' })).toHaveCount(0);
});
