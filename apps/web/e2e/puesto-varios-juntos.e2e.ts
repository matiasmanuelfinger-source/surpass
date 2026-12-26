import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken } from './second-factor';

/**
 * Ingreso y salida de varios juntos, como el «ingreso múltiple» de OpenKey: la guardia arma el
 * grupo buscando a cada uno (del padrón, con invitación o de una obra), carga la patente del que
 * maneja y registra a todos de una vez. Si uno no puede, no entra ninguno y el puesto dice quién.
 * Desde «Adentro ahora» elige varios y registra la salida de todos. Los que llegaron en un vehículo
 * salen juntos buscando la patente.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const LUIS = { email: 'luis.varios@example.com', name: 'Luis Varios' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

let communityId: string;
let luis: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  communityId = (await post('/communities', { name: 'Los Varios del Río' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Río' });
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo;telefono',
      '80;Sofía Río;28880111;propietario;11 5555-8080',
      '80;Mateo Río;45880222;conviviente;',
      '81;Carmen Limpieza;29881333;empleado;',
      '81;Rosa Limpieza;29881444;empleado;',
      '82;Valeria Otra;28882555;propietario;',
      '83;Pablo Pintor;30883111;proveedor;',
      '83;Lucas Pintor;30883222;proveedor;',
    ].join('\n'),
  });
  const member = await post(`${base}/members`, { email: LUIS.email, fullName: LUIS.name, role: 'guard' });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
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
  return { context, page };
}

const search = async (page: Page, text: string) => {
  await page.getByLabel('Quién entra o sale').fill(text);
  await page.getByLabel('Quién entra o sale').press('Enter');
};

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  luis = await session(browser, LUIS.email);
  await luis.page.getByRole('button', { name: 'Tomar Garita Río' }).click();
  await expect(luis.page.getByRole('heading', { name: 'Garita Río', level: 1 })).toBeVisible();
});

test.afterAll(async () => {
  await luis?.context.close();
});

test('la familia llega en un auto: la guardia la suma al grupo y registra a los dos juntos', async () => {
  const { page } = luis;
  await page.getByRole('button', { name: 'Entran varios juntos' }).click();
  const tray = page.getByRole('region', { name: /Entran juntos/ });
  await expect(tray).toContainText('Buscá a cada uno');

  await search(page, 'sofía río');
  await page.getByRole('button', { name: 'Sumar a Sofía Río al grupo' }).click();
  await search(page, 'mateo');
  await page.getByRole('button', { name: 'Sumar a Mateo Río al grupo' }).click();
  await expect(tray.getByRole('listitem')).toHaveCount(2);

  await tray.getByLabel('En un vehículo').check();
  await tray.getByLabel('Patente').fill('ac123bd');
  await tray.getByLabel('Marca, modelo y color').fill('Toyota Etios blanco');
  await expect(tray.getByRole('listitem').first()).toContainText('Maneja');
  await shot(page, '01-grupo-armado');
  await tray.getByRole('button', { name: 'Registrar ingreso de 2 juntos' }).click();
  await expect(page.getByRole('status')).toHaveText('Ingreso registrado de 2 juntos: Sofía Río, Mateo Río.');
  const latest = page.getByRole('region', { name: 'Últimos movimientos' });
  await expect(latest).toContainText('Sofía Río');
  await expect(latest).toContainText('Mateo Río');
});

test('las dos empleadas de otra UF entran juntas a pie', async () => {
  const { page } = luis;
  await page.getByRole('button', { name: 'Entran varios juntos' }).click();
  const tray = page.getByRole('region', { name: /Entran juntos/ });
  await search(page, 'carmen');
  await page.getByRole('button', { name: 'Sumar a Carmen Limpieza al grupo' }).click();
  await search(page, 'rosa limpieza');
  await page.getByRole('button', { name: 'Sumar a Rosa Limpieza al grupo' }).click();
  await tray.getByRole('button', { name: 'Registrar ingreso de 2 juntos' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Ingreso registrado de 2 juntos: Carmen Limpieza, Rosa Limpieza.',
  );
});

test('si alguien del grupo no puede entrar, no entra nadie y el puesto dice quién', async () => {
  const { page } = luis;
  await page.getByRole('button', { name: 'Entran varios juntos' }).click();
  const tray = page.getByRole('region', { name: /Entran juntos/ });
  await search(page, 'valeria');
  await page.getByRole('button', { name: 'Sumar a Valeria Otra al grupo' }).click();
  // Carmen ya figura adentro: no puede volver a entrar sin salir.
  await search(page, 'carmen');
  await page.getByRole('button', { name: 'Sumar a Carmen Limpieza al grupo' }).click();
  await tray.getByRole('button', { name: 'Registrar ingreso de 2 juntos' }).click();
  await expect(tray.getByRole('alert')).toContainText('No entró nadie. Carmen Limpieza: Esta persona figura adentro');
  await shot(page, '02-no-entra-nadie');
  await tray.getByRole('button', { name: 'Sacar a Carmen Limpieza del grupo' }).click();
  await tray.getByRole('button', { name: 'Registrar ingreso de 1 persona' }).click();
  await expect(page.getByRole('status')).toHaveText('Ingreso registrado de 1 persona: Valeria Otra.');
});

test('desde Adentro ahora salen las dos empleadas juntas', async () => {
  const { page } = luis;
  const inside = page.getByRole('region', { name: /Adentro ahora/ });
  await inside.getByLabel('Elegir a Carmen Limpieza para que salga con otros').check();
  await inside.getByLabel('Elegir a Rosa Limpieza para que salga con otros').check();
  await shot(page, '03-salen-juntas');
  await inside.getByRole('button', { name: 'Registrar salida de 2 juntos' }).click();
  // Entraron en el mismo momento: el orden en que se nombran puede variar.
  await expect(page.getByRole('status')).toHaveText(/^Salida registrada de 2 juntos: (Carmen|Rosa) Limpieza, (Carmen|Rosa) Limpieza\.$/);
  await expect(inside).not.toContainText('Carmen Limpieza');
});

test('un grupo con alguien que ya salió no sale: dice quién', async () => {
  const { page } = luis;
  // Vuelven a entrar las dos, una sale sola y después se intenta sacar a las dos juntas.
  await page.getByRole('button', { name: 'Entran varios juntos' }).click();
  const tray = page.getByRole('region', { name: /Entran juntos/ });
  await search(page, 'carmen');
  await page.getByRole('button', { name: 'Sumar a Carmen Limpieza al grupo' }).click();
  await search(page, 'rosa limpieza');
  await page.getByRole('button', { name: 'Sumar a Rosa Limpieza al grupo' }).click();
  await tray.getByRole('button', { name: 'Registrar ingreso de 2 juntos' }).click();
  await expect(page.getByRole('status')).toContainText('Ingreso registrado de 2 juntos');

  const inside = page.getByRole('region', { name: /Adentro ahora/ });
  await inside.getByLabel('Elegir a Carmen Limpieza para que salga con otros').check();
  await inside.getByLabel('Elegir a Rosa Limpieza para que salga con otros').check();
  // Otro guardia, en otro puesto, ya registró la salida de Rosa.
  const rosa = (await (
    await page.request.get(`/api/backend/communities/${communityId}/movements/inside`)
  ).json()) as { entryId: string; fullName: string }[];
  const rosaEntry = rosa.find((e) => e.fullName === 'Rosa Limpieza')!;
  const out = await page.request.post(`/api/backend/communities/${communityId}/movements/exits`, {
    data: { entryId: rosaEntry.entryId },
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(out.ok()).toBe(true);
  await inside.getByRole('button', { name: 'Registrar salida de 2 juntos' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'No salió nadie' })).toContainText('No salió nadie. Rosa Limpieza: Ese ingreso ya tiene registrada la salida.');
});

test('los pintores llegan en una camioneta y salen juntos buscando la patente', async () => {
  const { page } = luis;
  await page.getByRole('button', { name: 'Entran varios juntos' }).click();
  const tray = page.getByRole('region', { name: /Entran juntos/ });
  await search(page, 'pablo pintor');
  await page.getByRole('button', { name: 'Sumar a Pablo Pintor al grupo' }).click();
  await search(page, 'lucas pintor');
  await page.getByRole('button', { name: 'Sumar a Lucas Pintor al grupo' }).click();
  await tray.getByLabel('En un vehículo').check();
  await tray.getByLabel('Patente').fill('af456pt');
  await tray.getByRole('button', { name: 'Registrar ingreso de 2 juntos' }).click();
  await expect(page.getByRole('status')).toHaveText('Ingreso registrado de 2 juntos: Pablo Pintor, Lucas Pintor.');

  // En Adentro ahora, el acompañante dice en qué vehículo llegó.
  const inside = page.getByRole('region', { name: /Adentro ahora/ });
  await expect(inside.getByRole('listitem').filter({ hasText: 'Lucas Pintor' })).toContainText(
    'Llegó en el vehículo AF456PT',
  );

  await search(page, 'af456pt');
  const vehicle = page.getByRole('article', { name: 'Vehículo AF456PT: 2 adentro' });
  await expect(vehicle).toContainText('Llegaron juntos: Pablo Pintor, Lucas Pintor.');
  await shot(page, '05-salen-del-vehiculo');
  await vehicle.getByRole('button', { name: 'Salen los 2 del vehículo' }).click();
  await expect(page.getByRole('status')).toHaveText('Salida registrada de 2 juntos: Pablo Pintor, Lucas Pintor.');
  await expect(inside).not.toContainText('Pintor');
});
