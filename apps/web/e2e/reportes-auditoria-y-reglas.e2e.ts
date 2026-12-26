import { readFile } from 'node:fs/promises';
import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la entrega 6, administración: el reporte de movimientos con sus filtros y su
 * planilla, la auditoría (todo para la administración, solo la guardia para el jefe de seguridad)
 * y las reglas de acceso del barrio.
 *
 * El barrio, las cuentas y los movimientos se preparan por la API, como los dejaría la guardia.
 * Buscar, descargar, filtrar y cambiar reglas se hace en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const RITA = { name: 'Rita Guardia', email: 'rita.reporte@example.com' };
const TITO = { name: 'Tito Guardia', email: 'tito.reporte@example.com' };
const SARA = { name: 'Sara Jefa', email: 'sara.reporte@example.com' };
const ABEL = { name: 'Abel Administrador', email: 'abel.reporte@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 800 };

let communityId = '';
let abel: { context: BrowserContext; page: Page };

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  // El menú queda fijo al desplazarse: la captura de página entera se saca desde arriba.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
}

async function session(browser: Browser, email: string) {
  const context = await browser.newContext({
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  const page = await context.newPage();
  await login(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const search = (page: Page) => page.getByRole('form', { name: 'Buscar movimientos' });
const auditFilter = (page: Page) => page.getByRole('form', { name: 'Filtrar la auditoría' });
const rules = (page: Page) => page.getByRole('form', { name: 'Reglas de acceso' });
const rows = (page: Page) => page.locator('tbody tr');
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Busca con el formulario y espera la página nueva: es un formulario común, recarga. */
async function submitSearch(page: Page, fill: () => Promise<void>) {
  await fill();
  await Promise.all([page.waitForURL(/\?/), search(page).getByRole('button', { name: 'Buscar' }).click()]);
}

async function seed(api: APIRequestContext) {
  const tokenOf = async (credentials: { email: string; password: string }) =>
    (await apiToken(api, credentials));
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

  const platform = as(await tokenOf(SUPER_ADMIN));
  communityId = (await platform.post('/communities', { name: 'Barrancas del Reporte' })).id;
  const base = `/communities/${communityId}`;
  const gate = await platform.post(`${base}/gates`, { name: 'Acceso principal' });
  const post1 = await platform.post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 1' });
  const post2 = await platform.post(`${base}/gates/${gate.id}/posts`, { name: 'Puesto 2' });
  await platform.post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono;patente',
      '12;Ana Gómez;30.123.456;propietario;11 5555-1212;AB 123 CD',
      '15;Carla Ruiz;28999888;propietario;11 5555-1515;',
    ].join('\n'),
  });
  for (const [who, role] of [
    [RITA, 'guard'],
    [TITO, 'guard'],
    [SARA, 'security_chief'],
    [ABEL, 'community_admin'],
  ] as const) {
    const member = await platform.post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await platform.post(`${base}/members/${member.userId}/activation-link`, {});
    await platform.post('/auth/activate', { token: link.token, password: PASSWORD });
  }

  const lots = (await platform.get(`${base}/lots`)) as { id: string; code: string }[];
  const persons = (await platform.get(`${base}/persons`)) as { id: string; fullName: string }[];
  const lot = (code: string) => lots.find((l) => l.code === code)!.id;
  const person = (name: string) => persons.find((p) => p.fullName === name)!.id;

  // Rita en el puesto 1: entra y sale una visita de la UF 12, y entra un delivery a la UF 15.
  const rita = as(await tokenOf({ email: RITA.email, password: PASSWORD }));
  await rita.post(`${base}/shifts`, { guardPostId: post1.id });
  const marta = await rita.post(`${base}/movements/entries`, {
    visitor: { fullName: 'Marta Visita', documentNumber: '27111222' },
    lotId: lot('12'),
    plate: 'AC 456 DE',
    companions: 2,
    approval: { answeredByPersonId: person('Ana Gómez') },
  });
  await rita.post(`${base}/movements/entries`, {
    visitor: { fullName: 'Darío Reparto' },
    lotId: lot('15'),
    category: 'delivery',
    approval: { answeredByPersonId: person('Carla Ruiz') },
  });
  await rita.post(`${base}/movements/exits`, { entryId: marta.id });

  // Tito en el puesto 2: entra una visita a la UF 15 y sale la dueña de la UF 12 en su auto.
  const tito = as(await tokenOf({ email: TITO.email, password: PASSWORD }));
  await tito.post(`${base}/shifts`, { guardPostId: post2.id });
  await tito.post(`${base}/movements/entries`, {
    visitor: { fullName: 'Pedro Visita', documentNumber: '29333444' },
    lotId: lot('15'),
    approval: { answeredByPersonId: person('Carla Ruiz') },
  });
  await tito.post(`${base}/movements/exits`, { personId: person('Ana Gómez'), lotId: lot('12'), plate: 'AB123CD' });
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  abel = await session(browser, ABEL.email);
});

test.afterAll(async () => {
  await abel.context.close();
});

test('la administración encuentra reportes, reglas y auditoría en el menú', async () => {
  const { page } = abel;
  await expect(page.getByRole('heading', { name: /^Hoy en /, level: 1 })).toBeVisible();
  await expect(nav(page).getByRole('group')).toHaveText([/^Seguridad/, /^Vecinos/, /^Configuración/]);
  await expect(nav(page).getByRole('link')).toHaveText([
    'Inicio',
    'Movimientos',
    'Libro de novedades',
    'Paquetes',
    'Eventos del barrio',
    'Invitaciones del barrio',
    'Rondas',
    'Presentismo',
    'Bloqueos',
    'Emergencias',
    'Reportes',
    'Padrón',
    'Pedidos y reclamos',
    'Infracciones',
    'Comunicados',
    'Votaciones',
    'Documentos',
    'Expensas',
    'Espacios comunes',
    'Obras',
    'Usuarios',
    'Accesos y puestos',
    'Equipos',
    'Sectores',
    'Reglas de acceso',
    'Ajustes del barrio',
    'Auditoría',
  ]);
});

test('el reporte abre con los movimientos de los últimos 7 días', async () => {
  const { page } = abel;
  await nav(page).getByRole('link', { name: 'Reportes' }).click();
  await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('5 movimientos en los últimos 7 días.');
  await expect(rows(page)).toHaveCount(5);
  // Lo más nuevo arriba: la salida de la dueña de la UF 12, que registró Tito en el puesto 2.
  const first = rows(page).first();
  await expect(first).toContainText('Salió');
  await expect(first).toContainText('Ana Gómez');
  await expect(first).toContainText('AB123CD');
  await expect(first).toContainText('Puesto 2');
  await expect(first).toContainText('Tito Guardia');
  await shot(page, '12-reporte-movimientos');
});

test('el reporte se filtra por UF, persona, patente, guardia, sentido y tipo', async () => {
  const { page } = abel;
  const form = search(page);

  await submitSearch(page, () => form.getByLabel('UF').fill('12'));
  await expect(page.getByRole('status')).toContainText('3 movimientos');
  await expect(form.getByLabel('UF')).toHaveValue('12');

  await submitSearch(page, async () => {
    await form.getByLabel('UF').fill('');
    await form.getByLabel('Persona').fill('marta');
  });
  await expect(page.getByRole('status')).toContainText('2 movimientos');
  await expect(rows(page)).toContainText(['Marta Visita', 'Marta Visita']);

  await submitSearch(page, async () => {
    await form.getByLabel('Persona').fill('27.111.222');
  });
  await expect(page.getByRole('status')).toContainText('2 movimientos');

  await submitSearch(page, async () => {
    await form.getByLabel('Persona').fill('');
    await form.getByLabel('Patente').fill('ab 123');
  });
  await expect(page.getByRole('status')).toContainText('1 movimiento ');
  await expect(rows(page)).toContainText(['Ana Gómez']);

  await submitSearch(page, async () => {
    await form.getByLabel('Patente').fill('');
    await form.getByLabel('Guardia').selectOption({ label: 'Rita Guardia' });
  });
  await expect(page.getByRole('status')).toContainText('3 movimientos');
  await expect(rows(page).filter({ hasText: 'Tito Guardia' })).toHaveCount(0);

  await submitSearch(page, async () => {
    await form.getByLabel('Movimiento').selectOption({ label: 'Egresos' });
  });
  await expect(page.getByRole('status')).toContainText('1 movimiento ');
  await expect(rows(page)).toContainText(['Marta Visita']);

  await submitSearch(page, async () => {
    await form.getByLabel('Guardia').selectOption({ label: 'Todos' });
    await form.getByLabel('Movimiento').selectOption({ label: 'Todos' });
    await form.getByLabel('Tipo').selectOption({ label: 'Delivery' });
  });
  await expect(page.getByRole('status')).toContainText('1 movimiento ');
  await expect(rows(page)).toContainText(['Darío Reparto']);
});

test('una búsqueda sin resultados o con el período incompleto lo dice sin perder los filtros', async () => {
  const { page } = abel;
  await page.goto(`/b/${communityId}/reportes?persona=nadie`);
  await expect(page.getByText('No hay movimientos con esos filtros en los últimos 7 días')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Descargar planilla' })).toHaveCount(0);

  const form = search(page);
  await submitSearch(page, async () => {
    await form.getByLabel('Persona').fill('');
    await form.getByLabel('Desde').fill('2026-01-01');
  });
  await expect(page.locator('p[role=alert]')).toHaveText('No se pudo buscar con esos filtros. Indicá desde y hasta.');
  await expect(form.getByLabel('Desde')).toHaveValue('2026-01-01');
  // Aunque la búsqueda no valga, la lista de guardias sigue para corregirla.
  await expect(form.getByLabel('Guardia').getByRole('option')).toHaveText(['Todos', 'Rita Guardia', 'Tito Guardia']);
});

test('la planilla baja con lo mismo que se buscó', async () => {
  const { page } = abel;
  await page.goto(`/b/${communityId}/reportes?lote=12`);
  await expect(page.getByRole('status')).toContainText('3 movimientos');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Descargar planilla' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^movimientos_\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = (await readFile(await download.path(), 'utf8')).replace(/^\uFEFF/, '').trim().split('\r\n');
  expect(lines[0]).toBe(
    'Fecha;Hora;Sentido;Tipo;Nombre;Documento;UF;Patente;Acompañantes;Motivo del ingreso;Guardia;Puesto;Acceso;Estado;Observaciones',
  );
  expect(lines).toHaveLength(4);
  expect(lines.filter((line) => line.includes(';Marta Visita;27111222;12;AC456DE;2;'))).toHaveLength(2);
  expect(lines.filter((line) => line.includes(';Ana Gómez;'))).toHaveLength(1);
  expect(lines.some((line) => line.includes('Pedro Visita') || line.includes('Darío Reparto'))).toBe(false);
});

test('la auditoría muestra quién descargó la planilla y se filtra por área y por persona', async () => {
  const { page } = abel;
  await nav(page).getByRole('link', { name: 'Auditoría' }).click();
  await expect(page.getByRole('heading', { name: 'Auditoría', level: 1 })).toBeVisible();
  const exported = rows(page).filter({ hasText: 'Descargó la planilla de un reporte' });
  await expect(exported).toHaveCount(1);
  await expect(exported).toContainText('Abel Administrador');
  await expect(exported).toContainText('Reportes');
  await expect(exported).toContainText('Reporte: Movimientos');
  await expect(exported).toContainText('Filtros: UF: 12');
  await expect(exported).toContainText('Filas: 3');
  await expect(exported).not.toContainText('movements');
  await shot(page, '13-auditoria');

  const form = auditFilter(page);
  await form.getByLabel('Área').selectOption({ label: 'Reportes' });
  await Promise.all([page.waitForURL(/area=reports/), form.getByRole('button', { name: 'Ver' }).click()]);
  await expect(rows(page)).toHaveCount(1);
  await expect(form.getByLabel('Área')).toHaveValue('reports');

  await form.getByLabel('Área').selectOption({ label: 'Todas' });
  await form.getByLabel('Quién lo hizo').fill('rita');
  await Promise.all([page.waitForURL(/quien=rita/), form.getByRole('button', { name: 'Ver' }).click()]);
  // Rita abrió su turno, registró dos ingresos y una salida.
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).filter({ hasText: 'Rita Guardia' })).toHaveCount(4);
  await expect(rows(page).filter({ hasText: 'Abrió su turno' })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: 'Registró un ingreso' })).toHaveCount(2);
});

test('la administración cambia una regla de acceso y queda en la auditoría', async () => {
  const { page } = abel;
  await nav(page).getByRole('link', { name: 'Reglas de acceso' }).click();
  await expect(page.getByRole('heading', { name: 'Reglas de acceso', level: 1 })).toBeVisible();
  const form = rules(page);
  const wait = form.getByLabel('Espera antes de llamar por teléfono');
  const save = form.getByRole('button', { name: 'Guardar reglas' });
  await expect(wait).toHaveValue('60');
  await expect(form.getByLabel('Margen de una invitación con fecha')).toHaveValue('3');
  await expect(form.getByLabel('Largo máximo de una invitación por varios días')).toHaveValue('30');
  await expect(form.getByLabel('Permanencia máxima de un delivery')).toHaveValue('60');
  await expect(form.getByLabel('Permanencia máxima de un servicio')).toHaveValue('240');
  await expect(form.getByLabel('Cuánto dura un rechazo')).toHaveValue('12');
  await expect(form.getByLabel('Paquetes retirados a la vista del vecino')).toHaveValue('30');
  await expect(form.getByLabel('Aviso de un seguro o ART por vencer')).toHaveValue('15');
  await expect(form.getByLabel('Fotos del puesto guardadas')).toHaveValue('3650');
  await expect(save).toBeDisabled();
  await shot(page, '14-reglas-de-acceso');

  // Un cambio que se descarta no guarda nada.
  await wait.fill('45');
  await form.getByRole('button', { name: 'Descartar cambios' }).click();
  await expect(wait).toHaveValue('60');
  await expect(save).toBeDisabled();

  await wait.fill('90');
  await form.getByLabel('Permanencia máxima de un delivery').fill('30');
  await form.getByLabel('Cuánto dura un rechazo').fill('6');
  await save.click();
  await expect(form.getByRole('status')).toHaveText(
    'Reglas guardadas. Rigen desde ahora, para lo que se registre de acá en adelante.',
  );
  await expect(save).toBeDisabled();
  await shot(page, '15-reglas-guardadas');

  await page.reload();
  await expect(rules(page).getByLabel('Espera antes de llamar por teléfono')).toHaveValue('90');
  await expect(rules(page).getByLabel('Permanencia máxima de un delivery')).toHaveValue('30');
  await expect(rules(page).getByLabel('Cuánto dura un rechazo')).toHaveValue('6');

  await page.goto(`/b/${communityId}/auditoria?area=settings`);
  const changed = rows(page).filter({ hasText: 'Cambió las reglas de acceso del barrio' });
  await expect(changed).toHaveCount(1);
  await expect(changed).toContainText('Abel Administrador');
  await expect(changed).toContainText('Espera antes de llamar por teléfono (segundos): de 60 a 90');
  await expect(changed).toContainText('Permanencia máxima de un delivery (minutos): de 60 a 30');
  await expect(changed).toContainText('Cuánto dura un rechazo (horas): de 12 a 6');
});

test('un valor fuera de rango no se guarda y la pantalla dice entre cuánto y cuánto', async () => {
  const { page } = abel;
  await page.goto(`/b/${communityId}/reglas`);
  const form = rules(page);
  const wait = form.getByLabel('Espera antes de llamar por teléfono');
  await expect(form).toContainText('Entre 15 y 600. De fábrica: 60.');
  await wait.fill('5');
  await form.getByRole('button', { name: 'Guardar reglas' }).click();
  await expect(form.getByRole('status')).toHaveCount(0);
  expect(await wait.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow)).toBe(true);
  await page.reload();
  await expect(rules(page).getByLabel('Espera antes de llamar por teléfono')).toHaveValue('90');
});

test('en un teléfono los reportes, la auditoría y las reglas entran en el ancho', async () => {
  const { page } = abel;
  await page.setViewportSize(PHONE);
  for (const [path, heading] of [
    ['reportes', 'Reportes'],
    ['auditoria', 'Auditoría'],
    ['reglas', 'Reglas de acceso'],
  ]) {
    await page.goto(`/b/${communityId}/${path}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    expect(await overflow(page), `desborde horizontal en ${path}`).toBeLessThanOrEqual(0);
    await shot(page, `16-telefono-${path}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('el jefe de seguridad ve el reporte y solo la auditoría de la guardia', async ({ browser }) => {
  const sara = await session(browser, SARA.email);
  const { page } = sara;
  await expect(nav(page).getByRole('link', { name: 'Reportes' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Reglas de acceso' })).toHaveCount(0);
  await nav(page).getByRole('link', { name: 'Auditoría' }).click();
  await expect(page.getByRole('heading', { name: 'Auditoría', level: 1 })).toBeVisible();
  await expect(page.getByText('Ves lo que hizo la guardia. El resto del registro lo ve la administración.')).toBeVisible();
  await expect(auditFilter(page).getByLabel('Área')).toHaveCount(0);
  // Los dos turnos, los tres ingresos y las dos salidas; nada de la administración.
  await expect(rows(page)).toHaveCount(7);
  await expect(rows(page).filter({ hasText: 'Abel Administrador' })).toHaveCount(0);
  await expect(page.getByText('Descargó la planilla de un reporte')).toHaveCount(0);
  await shot(page, '17-auditoria-jefe-de-seguridad');

  // Pedir otra área a mano no la abre.
  await page.goto(`/b/${communityId}/auditoria?area=settings`);
  await expect(page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible();
  await page.goto(`/b/${communityId}/reglas`);
  await expect(page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible();

  await page.goto(`/b/${communityId}/reportes`);
  await expect(page.getByRole('status')).toContainText('5 movimientos');
  await sara.context.close();
});

test('un guardia no ve ni abre los reportes, la auditoría ni las reglas', async ({ browser }) => {
  const rita = await session(browser, RITA.email);
  const { page } = rita;
  // Rita sigue de turno: entra directo a su puesto.
  await expect(page.getByRole('heading', { name: 'Puesto 1', level: 1 })).toBeVisible();
  for (const name of ['Reportes', 'Auditoría', 'Reglas de acceso']) {
    await expect(nav(page).getByRole('link', { name })).toHaveCount(0);
  }
  for (const path of ['reportes', 'auditoria', 'reglas']) {
    await page.goto(`/b/${communityId}/${path}`);
    await expect(page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible();
  }
  await rita.context.close();
});
