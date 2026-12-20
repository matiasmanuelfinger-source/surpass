import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';
import { goTo, fromHome } from './menu';

/**
 * Recorrido de las correcciones del padrón: la administración corrige los datos de una persona,
 * la vigencia de un vínculo, un vehículo y una mascota, borra a quien se cargó por error, une a
 * una persona cargada dos veces, y renombra, da de baja y reactiva accesos y puestos de guardia.
 *
 * El barrio y sus datos se preparan por la API, como quedarían después de importar la planilla.
 * Corregir, quitar y dar de baja se hace en el navegador.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const ELSA = { name: 'Elsa Administradora', email: 'elsa.padron@example.com' };
const GABI = { name: 'Gabi Guardia', email: 'gabi.padron@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const PHONE = { width: 390, height: 800 };

let communityId = '';
let elsa: { context: BrowserContext; page: Page };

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
const row = (page: Page, name: RegExp) => page.getByRole('row', { name });
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function openLot(page: Page, code: string) {
  await goTo(page, 'Padrón');
  await page.getByRole('link', { name: code, exact: true }).click();
  await expect(page.getByRole('heading', { name: `UF ${code}` })).toBeVisible();
}

async function seed(api: APIRequestContext) {
  const tokenOf = async (credentials: { email: string; password: string }) =>
    (await apiToken(api, credentials));
  const headers = { Authorization: `Bearer ${await tokenOf(SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => {
    const res = await api.get(path, { headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };

  communityId = (await post('/communities', { name: 'Lomas del Padrón' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portón Norte' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita A' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita B' });
  // La planilla llegó con errores de tipeo: un apellido, un documento y una persona repetida.
  await post(`${base}/registry/import`, {
    csv: [
      'lote;nombre;documento;vinculo;telefono;hasta;patente',
      '7;Ana Peres;30123450;propietario;;;AA 111 AA',
      '7;Tomás Inquilino;33444555;inquilino;;31/03/2027;',
      '7;Ana Pérez Repetida;;conviviente;;;',
      '9;Carla Ruiz;28999888;propietario;;;',
      '10;Carla R.;;propietario;11 4321-0000;;AC 123 CD',
    ].join('\n'),
  });
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  const lot7 = lots.find((l) => l.code === '7')!.id;
  await post(`${base}/lots/${lot7}/pets`, { name: 'Roco', species: 'Perro' });

  for (const [who, role] of [
    [ELSA, 'community_admin'],
    [GABI, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
  // Carla ya tiene su cuenta del portal: no se la puede borrar del padrón sin quitarle el acceso.
  const carla = (await get(`${base}/persons?search=28999888`))[0];
  await post(`${base}/members/residents`, { personId: carla.id, email: 'carla.padron@example.com' });
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  elsa = await session(browser, ELSA.email);
  await fromHome(elsa.page, 'Padrón');
});

test.afterAll(async () => {
  await elsa?.context.close();
});

test.describe('correcciones en una UF', () => {
  test('corrige el nombre, el documento y el teléfono de una persona', async () => {
    const { page } = elsa;
    await openLot(page, '7');
    await row(page, /Ana Peres/).getByRole('button', { name: 'Corregir datos' }).click();

    const form = page.getByRole('form', { name: 'Corregir los datos de Ana Peres' });
    await expect(form.getByLabel('Nombre y apellido')).toHaveValue('Ana Peres');
    await expect(form.getByLabel('Documento')).toHaveValue('30123450');
    await shot(page, '01-corregir-persona');

    // Un documento que ya es de otra persona del barrio no se acepta, y el formulario sigue abierto.
    await form.getByLabel('Documento').fill('33444555');
    await form.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.locator('p[role=alert]')).toHaveText('Ya existe una persona con ese documento en el barrio');

    await form.getByLabel('Nombre y apellido').fill('Ana Pérez');
    await form.getByLabel('Documento').fill('30.123.456');
    await form.getByLabel('Teléfono').fill('11 5555-1212');
    await form.getByRole('button', { name: 'Guardar cambios' }).click();

    await expect(form).toHaveCount(0);
    await expect(row(page, /Ana Pérez 30123456/)).toBeVisible();
    await expect(row(page, /Ana Peres/)).toHaveCount(0);

    // El teléfono quedó guardado: al volver a abrir, el formulario lo trae.
    await row(page, /Ana Pérez 30123456/).getByRole('button', { name: 'Corregir datos' }).click();
    const again = page.getByRole('form', { name: 'Corregir los datos de Ana Pérez' });
    await expect(again.getByLabel('Teléfono')).toHaveValue('11 5555-1212');
    await again.getByRole('button', { name: 'Cancelar' }).click();
    await expect(again).toHaveCount(0);
  });

  test('extiende el alquiler de un inquilino sin quitarlo y volverlo a cargar', async () => {
    const { page } = elsa;
    const tomas = row(page, /Tomás Inquilino/);
    await expect(tomas).toContainText('Hasta el 31/03/2027');
    await tomas.getByRole('button', { name: 'Corregir datos' }).click();

    const form = page.getByRole('form', { name: 'Corregir los datos de Tomás Inquilino' });
    // Un inquilino no puede quedar sin fecha de fin.
    await expect(form.getByLabel('Fin del alquiler')).toHaveAttribute('required', '');
    await form.getByLabel('Fin del alquiler').fill('2028-03-31');
    await form.getByRole('button', { name: 'Guardar cambios' }).click();

    await expect(form).toHaveCount(0);
    await expect(row(page, /Tomás Inquilino/)).toContainText('Hasta el 31/03/2028');
  });

  test('borra del padrón a una persona cargada por error', async () => {
    const { page } = elsa;
    await row(page, /Ana Pérez Repetida/).getByRole('button', { name: 'Corregir datos' }).click();
    const form = page.getByRole('form', { name: 'Corregir los datos de Ana Pérez Repetida' });
    await form.getByRole('button', { name: 'Borrar del padrón' }).click();
    await shot(page, '02-borrar-persona');
    await form.getByRole('button', { name: 'Sí, borrar a Ana Pérez Repetida' }).click();

    await expect(form).toHaveCount(0);
    await expect(row(page, /Ana Pérez Repetida/)).toHaveCount(0);
    await expect(row(page, /Ana Pérez 30123456/)).toBeVisible();
  });

  test('corrige la patente de un vehículo y después lo quita', async () => {
    const { page } = elsa;
    const vehicle = row(page, /AA111AA/);
    await vehicle.getByRole('button', { name: 'Corregir' }).click();
    const form = page.getByRole('form', { name: 'Corregir el vehículo AA111AA' });
    await form.getByLabel('Patente').fill('ab 123 cd');
    await form.getByLabel('Marca y modelo').fill('Ford Ranger');
    await form.getByLabel('Color').fill('Gris');
    await form.getByRole('button', { name: 'Guardar cambios' }).click();

    await expect(form).toHaveCount(0);
    const fixed = row(page, /AB123CD/);
    await expect(fixed).toContainText('Ford Ranger Gris');
    await expect(row(page, /AA111AA/)).toHaveCount(0);

    await fixed.getByRole('button', { name: 'Quitar' }).click();
    await fixed.getByRole('button', { name: 'Sí, quitar AB123CD' }).click();
    await expect(page.getByText('Sin vehículos cargados.')).toBeVisible();
  });

  test('corrige una mascota y después la quita', async () => {
    const { page } = elsa;
    const pet = row(page, /Roco/);
    await pet.getByRole('button', { name: 'Corregir' }).click();
    const form = page.getByRole('form', { name: 'Corregir la mascota Roco' });
    await form.getByLabel('Nombre').fill('Rocco');
    await form.getByLabel('Notas').fill('No sale sin correa');
    await form.getByRole('button', { name: 'Guardar cambios' }).click();

    await expect(form).toHaveCount(0);
    const fixed = row(page, /Rocco/);
    await expect(fixed).toContainText('Perro. No sale sin correa');
    await shot(page, '03-lote-corregido');

    await fixed.getByRole('button', { name: 'Quitar' }).click();
    await fixed.getByRole('button', { name: 'Sí, quitar a Rocco' }).click();
    await expect(page.getByText('Sin mascotas cargadas.')).toBeVisible();
  });

  test('a quien tiene cuenta del portal no se lo borra: explica qué hacer antes', async () => {
    const { page } = elsa;
    await openLot(page, '9');
    await row(page, /Carla Ruiz/).getByRole('button', { name: 'Corregir datos' }).click();
    const form = page.getByRole('form', { name: 'Corregir los datos de Carla Ruiz' });
    await form.getByRole('button', { name: 'Borrar del padrón' }).click();
    await form.getByRole('button', { name: 'Sí, borrar a Carla Ruiz' }).click();
    await expect(page.locator('p[role=alert]')).toHaveText(
      'Esa persona tiene una cuenta del portal. Quitale primero el acceso desde Usuarios.',
    );
    await expect(row(page, /Carla Ruiz/)).toBeVisible();
  });

  test('une a una persona cargada dos veces: se queda con la otra UF y su vehículo', async () => {
    const { page } = elsa;
    await row(page, /Carla Ruiz/).getByRole('button', { name: 'Corregir datos' }).click();
    const merge = page.locator('.unir-personas');
    await merge.getByLabel('Nombre o documento de la otra ficha').fill('Carla');
    await merge.getByRole('button', { name: 'Buscar' }).click();
    const found = merge.getByRole('list', { name: 'Fichas encontradas' }).getByRole('listitem');
    await expect(found).toHaveCount(1);
    await expect(found).toContainText('Carla R. · Sin documento · UF 10');
    await found.getByRole('button', { name: 'Unir a esta' }).click();
    await shot(page, '05-unir-persona');
    await found.getByRole('button', { name: 'Sí, unir a Carla R. con Carla Ruiz' }).click();
    await expect(merge.getByRole('status')).toHaveText(/Uniste a Carla R\. con Carla Ruiz\./);
    await merge.getByRole('button', { name: 'Listo' }).click();

    // La ficha duplicada ya no figura: Carla Ruiz aparece en la UF 10 con el vehículo.
    await openLot(page, '10');
    await expect(row(page, /Carla Ruiz/)).toBeVisible();
    await expect(row(page, /Carla R\./)).toHaveCount(0);
    await expect(row(page, /AC123CD/)).toBeVisible();
    await openLot(page, '9');
  });

  test('en un teléfono la UF con el formulario abierto entra en el ancho', async () => {
    const { page } = elsa;
    await page.setViewportSize(PHONE);
    await openLot(page, '7');
    await row(page, /Ana Pérez/).getByRole('button', { name: 'Corregir datos' }).click();
    await expect(page.getByRole('form', { name: 'Corregir los datos de Ana Pérez' })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, '04-telefono-corregir-persona');
    await page.setViewportSize({ width: 1280, height: 720 });
  });
});

test.describe('accesos y puestos', () => {
  const gate = (page: Page, name: string) => page.getByRole('region', { name: `Acceso ${name}` });
  const post = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });

  test('cambia el nombre de un acceso y de un puesto', async () => {
    const { page } = elsa;
    await nav(page).getByRole('link', { name: 'Accesos y puestos' }).click();
    await expect(page.getByRole('heading', { name: 'Accesos y puestos', level: 1 })).toBeVisible();

    await gate(page, 'Portón Norte').getByRole('button', { name: 'Cambiar nombre de Portón Norte' }).click();
    await page.getByLabel('Nombre nuevo de Portón Norte').fill('Portería principal');
    await page.getByRole('button', { name: 'Guardar nombre' }).click();
    await expect(gate(page, 'Portería principal')).toBeVisible();
    await expect(gate(page, 'Portón Norte')).toHaveCount(0);

    await post(page, 'Garita A').getByRole('button', { name: 'Cambiar nombre de Garita A' }).click();
    await page.getByLabel('Nombre nuevo de Garita A').fill('Garita B');
    await page.getByRole('button', { name: 'Guardar nombre' }).click();
    await expect(page.locator('p[role=alert]')).toHaveText('Ya existe un puesto con ese nombre en ese acceso');
    await page.getByLabel('Nombre nuevo de Garita A').fill('Garita de entrada');
    await page.getByRole('button', { name: 'Guardar nombre' }).click();
    await expect(post(page, 'Garita de entrada')).toBeVisible();
    await expect(post(page, 'Garita A')).toHaveCount(0);
  });

  test('un acceso con puestos activos no se da de baja', async () => {
    const { page } = elsa;
    const porteria = gate(page, 'Portería principal');
    await porteria.getByRole('button', { name: 'Dar de baja el acceso' }).click();
    await porteria.getByRole('button', { name: 'Sí, dar de baja Portería principal' }).click();
    await expect(page.locator('p[role=alert]')).toHaveText('Ese acceso tiene puestos activos. Dalos de baja primero.');
  });

  test('un puesto dado de baja queda marcado y deja de ofrecerse a la guardia', async ({ browser }) => {
    const { page } = elsa;
    const garita = post(page, 'Garita B');
    await garita.getByRole('button', { name: 'Dar de baja' }).click();
    await garita.getByRole('button', { name: 'Sí, dar de baja Garita B' }).click();
    await expect(garita).toContainText('Dado de baja');
    await expect(garita.getByRole('button', { name: 'Reactivar Garita B' })).toBeVisible();
    await shot(page, '05-accesos-y-puestos');

    const gabi = await session(browser, GABI.email);
    await expect(gabi.page.getByRole('heading', { name: 'Puesto de guardia' })).toBeVisible();
    await expect(gabi.page.getByRole('button', { name: /Garita de entrada/ })).toBeVisible();
    await expect(gabi.page.getByText('Garita B')).toHaveCount(0);
    await gabi.context.close();
  });

  test('reactiva el puesto y vuelve a ofrecerse', async ({ browser }) => {
    const { page } = elsa;
    const garita = post(page, 'Garita B');
    await garita.getByRole('button', { name: 'Reactivar Garita B' }).click();
    await expect(garita).not.toContainText('Dado de baja');

    const gabi = await session(browser, GABI.email);
    await expect(gabi.page.getByRole('heading', { name: 'Puesto de guardia' })).toBeVisible();
    await expect(gabi.page.getByRole('button', { name: /Garita B/ })).toBeVisible();
    await gabi.context.close();
  });

  test('con todos sus puestos de baja, el acceso se da de baja y se puede reactivar', async () => {
    const { page } = elsa;
    for (const name of ['Garita B', 'Garita de entrada']) {
      const item = post(page, name);
      await item.getByRole('button', { name: 'Dar de baja' }).click();
      await item.getByRole('button', { name: `Sí, dar de baja ${name}` }).click();
      await expect(item).toContainText('Dado de baja');
    }
    const porteria = gate(page, 'Portería principal');
    await porteria.getByRole('button', { name: 'Dar de baja el acceso' }).click();
    await porteria.getByRole('button', { name: 'Sí, dar de baja Portería principal' }).click();
    await expect(porteria.getByRole('heading', { name: 'Portería principal' }).locator('..')).toContainText('Dado de baja');
    // A un acceso dado de baja no se le agregan puestos.
    await expect(porteria.getByRole('button', { name: 'Agregar puesto' })).toHaveCount(0);

    await porteria.getByRole('button', { name: 'Reactivar el acceso' }).click();
    await expect(porteria.getByRole('button', { name: 'Agregar puesto' })).toBeVisible();
  });

  test('en un teléfono la pantalla entra en el ancho', async () => {
    const { page } = elsa;
    await page.setViewportSize(PHONE);
    await expect(page.getByRole('heading', { name: 'Accesos y puestos', level: 1 })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, '06-telefono-accesos');
    await page.setViewportSize({ width: 1280, height: 720 });
  });
});
