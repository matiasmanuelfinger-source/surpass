import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { fakeQrCamera, showQr } from './camera';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Rondas: la jefa de seguridad da de alta los puntos de control, arma un recorrido e imprime la
 * hoja con los códigos. El rondín hace una ronda marcando cada punto con su código, la corta
 * antes con motivo y después hace una completa. La supervisora ve las rondas del día. Cambiar el
 * código de un punto deja de aceptar el impreso.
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
const JANA = { name: 'Jana Jefa', email: 'jana.rondas@example.com' };
const RUFO = { name: 'Rufo Rondín', email: 'rufo.rondas@example.com' };
const SARA = { name: 'Sara Supervisora', email: 'sara.rondas@example.com' };
const POINTS = ['Garita norte', 'Portón del fondo', 'Plaza central'];
const codes: Record<string, string> = {};

let jana: { context: BrowserContext; page: Page };
let rufo: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const communityId = (await post('/communities', { name: 'Las Acacias de la Ronda' })).id;
  const base = `/communities/${communityId}`;
  for (const [who, role] of [
    [JANA, 'security_chief'],
    [RUFO, 'patrol_guard'],
    [SARA, 'shift_supervisor'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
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
const pointCard = (page: Page, name: string) => page.getByRole('article', { name: `Punto ${name}` });

async function mark(page: Page, code: string) {
  const form = page.getByRole('form', { name: 'Marcar un punto' });
  await form.getByLabel('Código del punto').fill(code);
  await form.getByRole('button', { name: 'Marcar el punto' }).click();
}

async function startRound(page: Page) {
  await page
    .getByRole('article', { name: 'Recorrido Perímetro de noche' })
    .getByRole('button', { name: 'Empezar la ronda' })
    .click();
  await expect(page.getByRole('heading', { name: 'Perímetro de noche', level: 2 })).toBeVisible();
}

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
});

test('la jefa de seguridad da de alta los puntos y arma un recorrido', async () => {
  const { page } = jana;
  await nav(page).getByRole('link', { name: 'Rondas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Rondas', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Puntos y recorridos' }).click();
  await expect(page.getByText('Todavía no hay puntos de control')).toBeVisible();

  const form = page.getByRole('form', { name: 'Dar de alta un punto' });
  for (const name of POINTS) {
    await form.getByLabel('Nombre').fill(name);
    await form.getByLabel('Dónde está (opcional)').fill(`Indicación de ${name}`);
    await form.getByRole('button', { name: 'Dar de alta el punto' }).click();
    const card = pointCard(page, name);
    await expect(card).toContainText(/PC [A-Z2-7]{4} [A-Z2-7]{4}/);
    codes[name] = ((await card.locator('.codigo-punto').textContent()) ?? '').trim();
  }

  const routeForm = page.getByRole('form', { name: 'Armar un recorrido' });
  await routeForm.getByLabel('Nombre del recorrido').fill('Perímetro de noche');
  await routeForm.getByLabel('Minutos para hacerlo').fill('40');
  for (const name of POINTS) {
    await routeForm.getByLabel('Punto', { exact: true }).selectOption({ label: name });
    await routeForm.getByRole('button', { name: 'Sumar el punto' }).click();
  }
  await expect(routeForm.getByRole('list', { name: 'Puntos del recorrido' }).getByRole('listitem')).toHaveText([
    /Garita norte/,
    /Portón del fondo/,
    /Plaza central/,
  ]);
  await shot(page, '01-puntos-y-recorrido');
  await routeForm.getByRole('button', { name: 'Guardar el recorrido' }).click();
  const route = page.getByRole('article', { name: 'Recorrido Perímetro de noche' });
  await expect(route).toContainText('Garita norte, Portón del fondo, Plaza central');
  await expect(route).toContainText('40 minutos');
});

test('la hoja para imprimir muestra cada punto con su QR y su código', async () => {
  const { page } = jana;
  await page.getByRole('link', { name: 'Imprimir los puntos' }).click();
  await expect(page.getByRole('heading', { name: 'Puntos de control para imprimir', level: 1 })).toBeVisible();
  for (const name of POINTS) {
    const sheet = page.getByRole('figure', { name });
    await expect(sheet.getByRole('img', { name: `QR del punto ${name}` })).toBeVisible();
    await expect(sheet).toContainText(codes[name]);
  }
  await shot(page, '02-hoja-para-imprimir');
  await page.goBack();
});

test('el rondín entra directo a su ronda, marca puntos y la corta antes con motivo', async ({ browser }) => {
  rufo = await session(browser, RUFO.email);
  const { page } = rufo;
  await expect(page.getByRole('heading', { name: 'Mi ronda', level: 1 })).toBeVisible();
  await startRound(page);
  await expect(page.getByText('0 de 3 puntos')).toBeVisible();
  // Sin lector de QR en el navegador (o sin HTTPS) no se ofrece la cámara: se escribe el código.
  await expect(page.getByRole('button', { name: 'Leer el QR con la cámara' })).toHaveCount(0);

  await mark(page, codes['Garita norte'].toLowerCase());
  await expect(page.getByRole('status')).toContainText('Marcaste Garita norte.');
  await expect(page.getByText('1 de 3 puntos')).toBeVisible();
  await mark(page, 'PCAAAAAAAA');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Ese código no es de ningún punto de control del barrio.' }),
  ).toBeVisible();
  await mark(page, codes['Portón del fondo']);
  await expect(page.getByRole('status')).toContainText('Marcaste Portón del fondo.');
  const points = page.getByRole('list', { name: 'Puntos de la ronda' });
  await expect(points.getByRole('listitem').filter({ hasText: 'Garita norte' })).toContainText('Marcado a las');
  await expect(points.getByRole('listitem').filter({ hasText: 'Plaza central' })).toContainText('Falta');
  await shot(page, '03-ronda-en-curso');

  const end = page.getByRole('form', { name: 'Terminar la ronda antes' });
  await end.getByLabel('Motivo').fill('Se cortó la luz en la plaza');
  await end.getByRole('button', { name: 'Terminar la ronda' }).click();
  await expect(page.getByRole('status')).toContainText('Terminaste la ronda. Faltó 1 punto.');
  await expect(page.getByRole('button', { name: 'Empezar la ronda' })).toBeVisible();
});

test('una ronda con todos los puntos termina sola', async () => {
  const { page } = rufo;
  await startRound(page);
  for (const name of POINTS.slice(0, 2)) {
    await mark(page, codes[name]);
    await expect(page.getByRole('status')).toContainText(`Marcaste ${name}.`);
  }
  await mark(page, codes['Plaza central']);
  await expect(page.getByRole('status')).toContainText('Ronda completa: pasaste por los 3 puntos.');
  await expect(page.getByRole('button', { name: 'Empezar la ronda' })).toBeVisible();
});

test('la supervisora ve las rondas del día y cómo terminó cada una', async ({ browser }) => {
  const sara = await session(browser, SARA.email);
  const { page } = sara;
  await expect(page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await nav(page).getByRole('link', { name: 'Rondas', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Puntos y recorridos' })).toHaveCount(0);
  const rows = page.getByRole('row').filter({ hasText: 'Rufo Rondín' });
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Incompleta' })).toContainText('2 de 3');
  await expect(rows.filter({ hasText: 'Incompleta' })).toContainText('Se cortó la luz en la plaza');
  await expect(rows.filter({ hasText: 'Completa' }).filter({ hasNotText: 'Incompleta' })).toContainText('3 de 3');
  await shot(page, '04-rondas-del-dia');
  await sara.context.close();
});

test('con la cámara del teléfono el rondín lee el QR y el punto se marca solo', async ({ browser }) => {
  // Chromium sin ventana no tiene cámara ni lector de QR: se simulan los dos.
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  await fakeQrCamera(context);
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(RUFO.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, RUFO.email);
  await expect(page.getByRole('heading', { name: 'Mi ronda', level: 1 })).toBeVisible();
  await startRound(page);

  await page.getByRole('button', { name: 'Leer el QR con la cámara' }).click();
  await expect(page.getByLabel('Cámara apuntando al QR')).toBeVisible();
  await showQr(page, codes['Garita norte']);
  await expect(page.getByRole('status')).toContainText('Marcaste Garita norte.');
  await expect(page.getByText('1 de 3 puntos')).toBeVisible();
  await expect(page.getByLabel('Cámara apuntando al QR')).toBeHidden();
  await expect(page.getByLabel('Código del punto')).toHaveValue('');

  await page.getByRole('button', { name: 'Leer el QR con la cámara' }).click();
  await page.getByRole('button', { name: 'Cerrar la cámara' }).click();
  await expect(page.getByRole('button', { name: 'Leer el QR con la cámara' })).toBeVisible();
  await shot(page, '03b-ronda-con-camara');

  const end = page.getByRole('form', { name: 'Terminar la ronda antes' });
  await end.getByLabel('Motivo').fill('Prueba de la cámara');
  await end.getByRole('button', { name: 'Terminar la ronda' }).click();
  await expect(page.getByRole('status')).toContainText('Terminaste la ronda.');
  await context.close();
});

test('cambiar el código de un punto deja de aceptar el impreso', async () => {
  const { page } = jana;
  await page.getByRole('link', { name: 'Puntos y recorridos' }).click();
  const card = pointCard(page, 'Plaza central');
  await card.getByRole('button', { name: 'Cambiar el código' }).click();
  await card.getByRole('button', { name: 'Sí, cambiar el código' }).click();
  await expect(page.getByRole('status')).toContainText('Plaza central tiene un código nuevo: reimprimí su hoja.');
  await expect(card.locator('.codigo-punto')).not.toHaveText(codes['Plaza central']);

  const walker = rufo.page;
  await startRound(walker);
  await mark(walker, codes['Plaza central']);
  await expect(
    walker.getByRole('alert').filter({ hasText: 'Ese código no es de ningún punto de control del barrio.' }),
  ).toBeVisible();
});

/** La hora de Argentina de ahora más tantos minutos, como HH:MM, o null si ya no es hoy. */
function localTime(plusMinutes = 0): string | null {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Argentina/Buenos_Aires',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const value = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const minutes = value('hour') * 60 + value('minute') + plusMinutes;
  if (minutes < 0 || minutes >= 24 * 60) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

test('la jefa programa los horarios del recorrido y ve cuál se hizo y cuál no', async () => {
  const { page } = jana;
  const now = localTime()!;
  const before = localTime(-45);
  const times = before ? [before, now] : [now];
  await nav(page).getByRole('link', { name: 'Rondas', exact: true }).click();
  await page.getByRole('link', { name: 'Puntos y recorridos' }).click();
  const route = page.getByRole('article', { name: 'Recorrido Perímetro de noche' });
  await expect(route).toContainText('Sin horarios: se hace cuando haga falta');
  await route.getByText('Cambiar los horarios').click();
  const form = route.getByRole('form', { name: 'Horarios de Perímetro de noche' });
  await form.getByLabel('Horarios (opcional)').fill(times.join(', '));
  await form.getByRole('button', { name: 'Guardar los horarios' }).click();
  await expect(page.getByRole('status')).toContainText(`Perímetro de noche: todos los días a las`);
  await expect(route).toContainText(`Todos los días a las ${times.join(' y ')}`);

  await page.getByRole('link', { name: 'Rondas del día' }).click();
  const today = page.getByRole('region', { name: 'Programadas para hoy' });
  // Las rondas de Rufo empezaron hace un rato: cuentan para el horario de ahora.
  const current = today.getByRole('listitem').filter({ hasText: `${now} · Perímetro de noche` });
  await expect(current).toContainText('Hecha');
  await expect(current).toContainText('Rufo Rondín');
  if (before) {
    const missed = today.getByRole('listitem').filter({ hasText: `${before} · Perímetro de noche` });
    await expect(missed).toContainText('No se hizo');
  }
  await shot(page, '05-rondas-programadas');
});

test('el rondín ve en su ronda las programadas de hoy', async () => {
  const { page } = rufo;
  await page.reload();
  const today = page.getByRole('region', { name: 'Rondas programadas de hoy' });
  await expect(today.getByRole('listitem').filter({ hasText: 'Perímetro de noche' }).first()).toBeVisible();
});
