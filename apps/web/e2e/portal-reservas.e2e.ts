import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { fromHome, openNew } from './menu';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Reservas de espacios comunes: la administración da de alta el SUM con su horario; dos vecinas
 * reservan desde el portal, ven lo libre y lo ocupado del día y no pueden pisarse. Una cancela la
 * suya; la administración cancela otra con motivo y cambia el horario del espacio.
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
const ROSA = { email: 'rosa.reservas@example.com' };
const TITA = { email: 'tita.reservas@example.com' };
const ADA = { name: 'Ada Administradora', email: 'ada.reservas@example.com' };
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

let rosa: { context: BrowserContext; page: Page };
let tita: { context: BrowserContext; page: Page };
let ada: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const activate = async (base: string, userId: string) => {
    const link = await post(`${base}/members/${userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  };
  const communityId = (await post('/communities', { name: 'Las Lomas del SUM' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo',
      '81;Rosa Reserva;28555111;propietario',
      '82;Tita Vecina;28555222;propietario',
    ].join('\n'),
  });
  const member = await post(`${base}/members`, { email: ADA.email, fullName: ADA.name, role: 'community_admin' });
  await activate(base, member.userId);
  for (const [who, dni] of [
    [ROSA, '28555111'],
    [TITA, '28555222'],
  ] as const) {
    const persons = await (await api.get(`${base}/persons?search=${dni}`, { headers })).json();
    const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: who.email });
    await activate(base, access.userId);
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

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const dayRegion = (page: Page) => page.getByRole('region', { name: /^Horarios del / });

async function reserve(page: Page, from: string, until: string, note?: string) {
  const form = page.getByRole('form', { name: 'Reservar' });
  await form.getByLabel('Desde').selectOption(from);
  await form.getByLabel('Hasta').selectOption(until);
  if (note) await form.getByLabel('Para qué (opcional)').fill(note);
  await form.getByRole('button', { name: 'Reservar' }).click();
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  ada = await session(browser, ADA.email);
  await fromHome(ada.page, 'Padrón');
  rosa = await session(browser, ROSA.email);
  await fromHome(rosa.page, 'Invitaciones');
  tita = await session(browser, TITA.email);
  await fromHome(tita.page, 'Invitaciones');
});

test.afterAll(async () => {
  await rosa?.context.close();
  await tita?.context.close();
  await ada?.context.close();
});

test('sin espacios cargados, el vecino ve que todavía no hay qué reservar', async () => {
  const { page } = rosa;
  await nav(page).getByRole('link', { name: 'Reservas' }).click();
  await expect(page.getByText('Todavía no hay espacios para reservar')).toBeVisible();
});

test('la administración da de alta el SUM con su horario y sus límites', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Espacios comunes' }).click();
  await expect(page.getByRole('heading', { name: 'Espacios comunes', level: 1 })).toBeVisible();
  const form = page.getByRole('form', { name: 'Dar de alta un espacio' });
  await form.getByLabel('Nombre').fill('SUM');
  await form.getByLabel('Descripción (opcional)').fill('Salón con parrilla');
  await form.getByLabel('Abre').fill('10:00');
  await form.getByLabel('Cierra').fill('22:00');
  await form.getByLabel('Horas por reserva').fill('4');
  await form.getByRole('button', { name: 'Dar de alta el espacio' }).click();
  await expect(page.getByRole('status')).toContainText('SUM ya se puede reservar desde el portal.');
  await expect(page.getByRole('article', { name: 'Espacio SUM' })).toContainText(
    'Salón con parrilla. De 10:00 a 22:00, hasta 4 horas por reserva',
  );
});

test('una vecina ve lo libre del día y reserva para su UF', async () => {
  const { page } = rosa;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Reservas', level: 1 })).toBeVisible();
  await expect(dayRegion(page)).toContainText('Libre: 10:00 a 22:00');
  await reserve(page, '18:00', '22:00', 'Cumpleaños de Sofi');
  await expect(page.getByRole('status')).toContainText(/Reservaste SUM el .* de 18:00 a 22:00\./);
  await expect(dayRegion(page)).toContainText('Libre: 10:00 a 18:00');
  await expect(dayRegion(page)).toContainText('18:00 a 22:00: tu reserva (UF 81, Rosa Reserva)');
  await expect(page.getByRole('heading', { name: 'Mis reservas (1)' })).toBeVisible();
  await shot(page, '01-reservar');
});

test('otra vecina ve ese horario ocupado sin saber de quién, y no lo puede pisar', async () => {
  const { page } = tita;
  await nav(page).getByRole('link', { name: 'Reservas' }).click();
  await expect(dayRegion(page)).toContainText('18:00 a 22:00: reservado');
  await expect(dayRegion(page)).not.toContainText('Rosa');
  await reserve(page, '20:00', '22:00');
  await expect(page.getByRole('form', { name: 'Reservar' }).getByRole('alert')).toContainText(
    'Ese horario ya está reservado.',
  );
  await reserve(page, '12:00', '14:00');
  await expect(page.getByRole('status')).toContainText('de 12:00 a 14:00.');
});

test('la vecina cancela su reserva y el horario queda libre', async () => {
  const { page } = rosa;
  await page.reload();
  const booking = page.getByRole('article', { name: /^Reserva de SUM/ });
  await booking.getByRole('button', { name: 'Cancelar' }).click();
  await booking.getByLabel('Motivo (opcional)').fill('Se pasó para el sábado');
  await booking.getByRole('button', { name: 'Cancelar la reserva' }).click();
  await expect(page.getByRole('status')).toContainText('Cancelaste la reserva de SUM');
  await expect(page.getByRole('heading', { name: 'Mis reservas (0)' })).toBeVisible();
  await expect(dayRegion(page)).toContainText('Libre: 10:00 a 12:00, 14:00 a 22:00');
});

test('la administración ve las reservas, cancela una con motivo y cambia el horario', async () => {
  const { page } = ada;
  await page.reload();
  const titaBooking = page.getByRole('article', { name: /^Reserva de SUM, .* de 12:00 a 14:00$/ });
  await expect(titaBooking).toContainText('UF 82, la hizo Tita Vecina');
  await expect(page.getByRole('article', { name: /de 18:00 a 22:00$/ })).toContainText(
    'Cancelada por Rosa Reserva: Se pasó para el sábado',
  );
  await titaBooking.getByRole('button', { name: 'Cancelar' }).click();
  await titaBooking.getByLabel('Motivo, para avisarle al vecino').fill('Mantenimiento del salón');
  await titaBooking.getByRole('button', { name: 'Cancelar la reserva' }).click();
  await expect(page.getByRole('status')).toContainText('Avisale a Tita Vecina.');
  await expect(page.getByRole('article', { name: /de 12:00 a 14:00$/ })).toContainText(
    'Cancelada por Ada Administradora: Mantenimiento del salón',
  );

  const space = page.getByRole('article', { name: 'Espacio SUM' });
  await space.getByRole('button', { name: 'Cambiar horario y límites' }).click();
  await space.getByLabel('Cierra').fill('23:00');
  await space.getByRole('button', { name: 'Guardar los cambios' }).click();
  await expect(page.getByRole('status')).toContainText('Guardaste el horario y los límites de SUM.');
  await expect(space).toContainText('De 10:00 a 23:00');
  await shot(page, '02-espacios-comunes');

  await tita.page.reload();
  await expect(tita.page.getByRole('region', { name: 'Últimos 30 días' })).toContainText(
    'Cancelada por Ada Administradora: Mantenimiento del salón',
  );
  await expect(dayRegion(tita.page)).toContainText('Libre: 10:00 a 23:00');
});

test('la vecina arma su evento en el SUM reservado y la reserva queda atada al evento', async () => {
  const { page } = tita;
  await page.reload();
  await reserve(page, '14:00', '18:00');
  await expect(page.getByRole('status')).toContainText('de 14:00 a 18:00.');

  await nav(page).getByRole('link', { name: 'Eventos' }).click();
  const form = page.getByRole('form', { name: 'Armar un evento' });
  await form.getByLabel('Qué se festeja').fill('Cumple de Tita');
  await expect(form.getByLabel('Dónde')).toContainText('SUM, ');
  await form.getByLabel('Dónde').selectOption({ index: 1 });
  await expect(form.getByLabel('Desde la hora')).toHaveValue('14:00');
  await expect(form.getByLabel('Hasta la hora')).toHaveValue('18:00');
  await form.getByLabel('Hasta la hora').fill('19:00');
  await form.getByRole('button', { name: 'Armar el evento' }).click();
  await expect(form.getByRole('alert')).toContainText('El evento tiene que quedar dentro de la reserva del SUM, de 14:00 a 18:00.');
  await form.getByLabel('Desde la hora').fill('15:00');
  await form.getByLabel('Hasta la hora').fill('18:00');
  await shot(page, '03-evento-en-el-sum');
  await form.getByRole('button', { name: 'Armar el evento' }).click();
  await expect(page.getByRole('article', { name: /Cumple de Tita/ })).toContainText('SUM (UF 82)');

  await nav(page).getByRole('link', { name: 'Reservas' }).click();
  const booking = page.getByRole('article', { name: /^Reserva de SUM, .* de 14:00 a 18:00$/ });
  await expect(booking).toContainText('Evento: Cumple de Tita. Para cancelar la reserva, cancelá primero el evento');
  await expect(booking.getByRole('button', { name: 'Cancelar' })).toHaveCount(0);
});

test('con aprobación previa, la reserva espera a la administración y el horario rechazado pasa a la lista de espera', async () => {
  const space = ada.page.getByRole('article', { name: 'Espacio SUM' });
  await ada.page.reload();
  await space.getByRole('button', { name: 'Cambiar horario y límites' }).click();
  await space.getByLabel('Cada reserva la aprueba la administración').check();
  await space.getByRole('button', { name: 'Guardar los cambios' }).click();
  await expect(ada.page.getByRole('status')).toContainText('Guardaste el horario y los límites de SUM.');

  await rosa.page.reload();
  await expect(rosa.page.getByText('Cada reserva la aprueba la administración.')).toBeVisible();
  await reserve(rosa.page, '10:00', '12:00');
  await expect(rosa.page.getByRole('status')).toContainText('Queda pendiente hasta que la administración la apruebe.');
  await expect(rosa.page.getByRole('article', { name: /de 10:00 a 12:00$/ })).toContainText('Espera la aprobación');

  // Tita quiere el mismo horario: se anota en la lista de espera.
  await tita.page.reload();
  const form = tita.page.getByRole('form', { name: 'Reservar' });
  await form.getByLabel('Desde').selectOption('10:00');
  await form.getByLabel('Hasta').selectOption('12:00');
  await form.getByRole('button', { name: 'Anotarme en la lista de espera' }).click();
  await expect(tita.page.getByRole('status')).toContainText('Estás en el lugar 1');
  await expect(tita.page.getByRole('region', { name: /^Lista de espera/ })).toContainText('Lugar 1 en la lista');
  await shot(tita.page, '04-lista-de-espera');

  // La administración rechaza la de Rosa: el horario le llega a Tita, que también espera la aprobación.
  await ada.page.reload();
  const toApprove = ada.page.getByRole('region', { name: 'Para aprobar (1)' });
  await expect(ada.page.getByRole('region', { name: /^Lista de espera/ })).toContainText('UF 82, Tita Vecina. Lugar 1.');
  await shot(ada.page, '05-para-aprobar');
  await toApprove.getByRole('button', { name: 'Rechazar' }).click();
  await toApprove.getByLabel('Motivo, para avisarle al vecino').fill('Ese día se pinta el salón');
  await toApprove.getByRole('button', { name: 'Rechazar la reserva' }).click();
  await expect(ada.page.getByRole('status')).toContainText('Rechazaste la reserva de SUM');
  const titas = ada.page.getByRole('region', { name: 'Para aprobar (1)' });
  await expect(titas).toContainText('UF 82, la hizo Tita Vecina. De la lista de espera');
  await titas.getByRole('button', { name: 'Aprobar' }).click();
  await expect(ada.page.getByRole('status')).toContainText('Aprobaste la reserva de SUM');

  await tita.page.reload();
  const got = tita.page.getByRole('article', { name: /de 10:00 a 12:00$/ });
  await expect(got).toContainText('De la lista de espera');
  await expect(got).not.toContainText('Espera la aprobación');
  await rosa.page.reload();
  await expect(rosa.page.getByRole('region', { name: 'Últimos 30 días' })).toContainText(
    'Rechazada por Ada Administradora: Ese día se pinta el salón',
  );
});

test('un espacio con precio carga la reserva a las expensas de la UF, y cancelarla la anula', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Espacios comunes' }).click();
  await openNew(page, 'Dar de alta un espacio');
  const form = page.getByRole('form', { name: 'Dar de alta un espacio' });
  await form.getByLabel('Nombre').fill('Quincho');
  await form.getByLabel('Abre').fill('10:00');
  await form.getByLabel('Cierra').fill('22:00');
  await form.getByLabel('Precio por reserva (opcional)').fill('12.500');
  await form.getByRole('button', { name: 'Dar de alta el espacio' }).click();
  await expect(page.getByRole('article', { name: 'Espacio Quincho' })).toContainText('Cada reserva cuesta $ 12.500,00.');

  await rosa.page.reload();
  await rosa.page.getByRole('form', { name: 'Reservar' }).getByLabel('Espacio').selectOption({ label: 'Quincho' });
  await expect(rosa.page.getByText('Cuesta $ 12.500,00, que se carga a las expensas de la UF; si la cancelás, se anula.')).toBeVisible();
  await reserve(rosa.page, '12:00', '14:00');
  await expect(rosa.page.getByRole('status')).toContainText('Reservaste Quincho');
  const booking = rosa.page.getByRole('article', { name: /^Reserva de Quincho/ });
  await expect(booking).toContainText('$ 12.500,00 a las expensas');
  await shot(rosa.page, '06-reserva-con-precio');

  await nav(rosa.page).getByRole('link', { name: 'Expensas' }).click();
  const account = rosa.page.getByRole('article', { name: 'Cuenta de la UF 81' });
  await expect(account).toContainText('Reserva: Quincho');
  await expect(account).toContainText('Debe $ 12.500,00');

  await nav(rosa.page).getByRole('link', { name: 'Reservas' }).click();
  await booking.getByRole('button', { name: 'Cancelar' }).click();
  await booking.getByRole('button', { name: 'Cancelar la reserva' }).click();
  await expect(rosa.page.getByRole('status')).toContainText('Cancelaste la reserva de Quincho');
  await nav(rosa.page).getByRole('link', { name: 'Expensas' }).click();
  await expect(account).toContainText('Anulación: Reserva: Quincho');
  await expect(account).toContainText('Al día');
});

test('con plazo para cancelar sin cargo, el vecino que cancela tarde paga igual la reserva', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Espacios comunes' }).click();
  await openNew(page, 'Dar de alta un espacio');
  const form = page.getByRole('form', { name: 'Dar de alta un espacio' });
  await form.getByLabel('Nombre').fill('Parrilla');
  await form.getByLabel('Abre').fill('10:00');
  await form.getByLabel('Cierra').fill('22:00');
  await form.getByLabel('Precio por reserva (opcional)').fill('6.000');
  await form.getByLabel('Cancelar sin cargo hasta (horas antes)').fill('168');
  await form.getByRole('button', { name: 'Dar de alta el espacio' }).click();
  await expect(page.getByRole('article', { name: 'Espacio Parrilla' })).toContainText(
    'Cada reserva cuesta $ 6.000,00. Se cancela sin cargo hasta 168 horas antes.',
  );

  await nav(rosa.page).getByRole('link', { name: 'Reservas' }).click();
  await rosa.page.getByRole('form', { name: 'Reservar' }).getByLabel('Espacio').selectOption({ label: 'Parrilla' });
  await expect(
    rosa.page.getByText('si la cancelás hasta 168 horas antes, se anula; después, queda.', { exact: false }),
  ).toBeVisible();
  await reserve(rosa.page, '16:00', '18:00');
  await expect(rosa.page.getByRole('status')).toContainText('Reservaste Parrilla');
  const booking = rosa.page.getByRole('article', { name: /^Reserva de Parrilla/ });
  await expect(booking).toContainText('Ya pasó el plazo para cancelar sin cargo: si la cancelás, el cargo queda en las expensas.');
  await shot(rosa.page, '07-reserva-cancelar-tarde');
  await booking.getByRole('button', { name: 'Cancelar' }).click();
  await booking.getByRole('button', { name: 'Cancelar la reserva' }).click();
  await expect(rosa.page.getByRole('status')).toContainText('Cancelaste la reserva de Parrilla');

  await nav(rosa.page).getByRole('link', { name: 'Expensas' }).click();
  const account = rosa.page.getByRole('article', { name: 'Cuenta de la UF 81' });
  await expect(account).toContainText('Reserva: Parrilla');
  await expect(account).not.toContainText('Anulación: Reserva: Parrilla');
  await expect(account).toContainText('Debe $ 6.000,00');
});

test('con un porcentaje elegido, el vecino que cancela tarde paga solo esa parte', async () => {
  const { page } = ada;
  await nav(page).getByRole('link', { name: 'Espacios comunes' }).click();
  await openNew(page, 'Dar de alta un espacio');
  const form = page.getByRole('form', { name: 'Dar de alta un espacio' });
  await form.getByLabel('Nombre').fill('Pileta');
  await form.getByLabel('Abre').fill('10:00');
  await form.getByLabel('Cierra').fill('22:00');
  await form.getByLabel('Precio por reserva (opcional)').fill('4.000');
  await form.getByLabel('Cancelar sin cargo hasta (horas antes)').fill('168');
  await form.getByLabel('Se cobra al cancelar tarde (%)').fill('25');
  await form.getByRole('button', { name: 'Dar de alta el espacio' }).click();
  await expect(page.getByRole('article', { name: 'Espacio Pileta' })).toContainText(
    'Se cancela sin cargo hasta 168 horas antes; después se cobra el 25 %.',
  );

  await nav(rosa.page).getByRole('link', { name: 'Reservas' }).click();
  await rosa.page.getByRole('form', { name: 'Reservar' }).getByLabel('Espacio').selectOption({ label: 'Pileta' });
  await expect(
    rosa.page.getByText('si la cancelás hasta 168 horas antes, se anula; después, se cobra el 25 %.', { exact: false }),
  ).toBeVisible();
  await reserve(rosa.page, '16:00', '18:00');
  await expect(rosa.page.getByRole('status')).toContainText('Reservaste Pileta');
  const booking = rosa.page.getByRole('article', { name: /^Reserva de Pileta/ });
  await expect(booking).toContainText('si la cancelás, se cobra el 25 % en las expensas.');
  await booking.getByRole('button', { name: 'Cancelar' }).click();
  await booking.getByRole('button', { name: 'Cancelar la reserva' }).click();
  await expect(rosa.page.getByRole('status')).toContainText('Cancelaste la reserva de Pileta');

  await nav(rosa.page).getByRole('link', { name: 'Expensas' }).click();
  const account = rosa.page.getByRole('article', { name: 'Cuenta de la UF 81' });
  await expect(account).toContainText('Devolución del 75 %: Reserva: Pileta');
  await expect(account).toContainText('Devuelto en parte');
  // 6.000 de la parrilla y 1.000 de la pileta.
  await expect(account).toContainText('Debe $ 7.000,00');
  await shot(rosa.page, '08-reserva-cancelar-tarde-con-porcentaje');
});
