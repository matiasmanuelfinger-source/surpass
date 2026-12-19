import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Obras y contratistas: la administración carga la obra de una UF con su personal y el seguro de
 * cada uno; el guardia deja entrar en un toque a quien está en regla y ve por qué no puede entrar
 * quien no lo está.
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
const LIA = { name: 'Lía Administradora', email: 'lia.obras@example.com' };
const NICO = { name: 'Nico Guardia', email: 'nico.obras@example.com' };

let lia: { context: BrowserContext; page: Page };
let nico: { context: BrowserContext; page: Page };

const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const isoDay = (offset = 0) => {
  const at = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(at);
};
/** Día de la semana de hoy en Argentina: 1 es lunes y 7 es domingo. */
const isoWeekday = () => {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'short' }).format(new Date());
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(name) + 1;
};
const DAY_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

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
const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};
const workCard = (page: Page, code: string) => page.getByRole('article', { name: `Obra de la UF ${code}` });

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const communityId = (await post('/communities', { name: 'El Ombú de las Obras' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Acceso de servicio' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita de obras' });
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '41;Rosa Dueña;24555111;propietario',
      '42;Tito Dueño;24555222;propietario',
    ].join('\n'),
  });
  for (const [who, role] of [
    [LIA, 'community_admin'],
    [NICO, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
}

/** Carga una obra desde el formulario. `days` son los días de trabajo, 1 es lunes. */
async function loadWork(page: Page, w: { lot: string; what: string; contractor: string; days: number[] }) {
  const form = page.getByRole('form', { name: 'Cargar una obra' });
  await form.getByLabel('UF').selectOption({ label: w.lot });
  await form.getByLabel('Qué obra es').fill(w.what);
  await form.getByLabel('Empresa o constructor').fill(w.contractor);
  await form.getByLabel('Responsable en la obra (opcional)').fill('Carlos Capataz');
  await form.getByLabel('Su teléfono').fill('11 5555-4141');
  await form.getByLabel('Hasta', { exact: true }).fill(isoDay(60));
  await form.getByLabel('Desde la hora').fill('00:00');
  await form.getByLabel('Hasta la hora').fill('23:59');
  for (const [i, label] of DAY_LABELS.entries()) {
    await form.getByRole('checkbox', { name: label }).setChecked(w.days.includes(i + 1));
  }
  await form.getByRole('button', { name: 'Cargar la obra' }).click();
  await expect(page.getByRole('status')).toContainText(`Obra cargada en la UF ${w.lot}`);
}

async function addWorker(page: Page, lot: string, name: string, document: string) {
  const form = page.getByRole('form', { name: `Sumar personal a la obra de la UF ${lot}` });
  await form.getByLabel('Nombre y apellido').fill(name);
  await form.getByLabel('Documento').fill(document);
  await form.getByLabel('Seguro hasta').fill(isoDay(30));
  await form.getByRole('button', { name: 'Sumar a la obra' }).click();
  await expect(page.getByRole('status')).toContainText(`${name} quedó en la obra de la UF ${lot}`);
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  lia = await session(browser, LIA.email);
  await expect(lia.page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  nico = await session(browser, NICO.email);
  await expect(nico.page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await nico.page.getByRole('button', { name: 'Tomar Garita de obras' }).click();
  await expect(nico.page.getByRole('heading', { name: 'Garita de obras', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await lia?.context.close();
  await nico?.context.close();
});

test('la administración carga una obra con su personal y el seguro de cada uno', async () => {
  const { page } = lia;
  await nav(page).getByRole('link', { name: 'Obras' }).click();
  await expect(page.getByRole('heading', { name: 'Obras', level: 1 })).toBeVisible();
  await expect(page.getByText('No hay obras en curso')).toBeVisible();

  await loadWork(page, {
    lot: '41',
    what: 'Ampliación de la casa',
    contractor: 'Constructora Andina',
    days: [1, 2, 3, 4, 5, 6, 7],
  });
  await addWorker(page, '41', 'Juan Albañil', '30111222');

  const card = workCard(page, '41');
  await expect(card).toContainText('UF 41: Ampliación de la casa');
  await expect(card).toContainText('En curso');
  await expect(card).toContainText('Constructora Andina · responsable Carlos Capataz (11 5555-4141)');
  await expect(card.getByRole('table')).toContainText('30.111.222');
  await shot(page, 'obras-01-lista');
});

test('el guardia deja entrar en un toque a quien está en regla', async () => {
  const { page } = nico;
  await search(page, '30111222');
  await page.getByRole('button', { name: 'Registrar ingreso de Juan Albañil a la obra' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Ingreso registrado: Juan Albañil, obra de la UF 41.' }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: /Adentro ahora/ }).getByRole('listitem')).toHaveCount(1);
});

test('fuera del día de la obra, el puesto ve por qué no puede entrar', async () => {
  const today = isoWeekday();
  await loadWork(lia.page, {
    lot: '42',
    what: 'Pileta',
    contractor: 'Piletas del Sur',
    days: [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== today),
  });
  await addWorker(lia.page, '42', 'Pedro Pintor', '30111333');

  const { page } = nico;
  await search(page, 'Pedro Pintor');
  const card = page.getByRole('article').filter({ hasText: 'Pedro Pintor' });
  await expect(card).toContainText('Fuera del día u horario de la obra: hoy no puede entrar');
  await expect(card).toContainText('obra de la UF 42: Pileta (Piletas del Sur)');
  await expect(card.getByRole('button', { name: /Registrar ingreso/ })).toHaveCount(0);
  await shot(page, 'obras-02-puesto');
});

test('se renueva un seguro, se quita a alguien y se da por terminada una obra', async () => {
  const { page } = lia;
  const card41 = workCard(page, '41');
  await card41.getByRole('button', { name: 'Renovar el seguro de Juan Albañil' }).click();
  await card41.getByLabel('Seguro nuevo de Juan Albañil, hasta').fill(isoDay(90));
  await card41.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('status')).toContainText('Se renovó el seguro de Juan Albañil.');

  const card42 = workCard(page, '42');
  await card42.getByRole('button', { name: 'Quitar a Pedro Pintor' }).click();
  await card42.getByRole('button', { name: 'Sí, quitar a Pedro Pintor' }).click();
  await expect(page.getByRole('status')).toContainText('Pedro Pintor ya no figura en la obra.');

  await card42.getByRole('button', { name: 'Dar por terminada' }).click();
  await card42.getByLabel('Por qué se termina').fill('El dueño suspendió la obra');
  await card42.getByRole('button', { name: 'Dar por terminada la obra' }).click();
  await expect(page.getByRole('status')).toContainText('La obra de la UF 42 quedó terminada.');
  await expect(workCard(page, '42')).toContainText('Terminada');
  await expect(workCard(page, '42')).toContainText('El dueño suspendió la obra');
  await shot(page, 'obras-03-terminada');

  await nico.page.goto(nico.page.url());
  await search(nico.page, 'Pedro Pintor');
  await expect(nico.page.getByText('No hay nadie en el padrón ni adentro que coincida')).toBeVisible();
});
