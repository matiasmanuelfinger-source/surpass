import { Page, expect, test } from '@playwright/test';
import { tmpdir } from 'os';
import { join } from 'path';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { passSecondFactor } from './second-factor';

/**
 * Recorrido completo de la entrega 2, en el orden en que se pone en marcha un barrio:
 * la plataforma lo crea y da de alta a su administrador, que activa su cuenta, importa el
 * padrón, lo corrige a mano, configura accesos y suma a la guardia.
 */
test.describe.configure({ mode: 'serial' });

const ADMIN = { name: 'Marta Administradora', email: 'marta@example.com', password: 'una frase larga para marta' };
const SHOTS = process.env.E2E_SCREENSHOTS;
let activationUrl = '';

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function login(page: Page, email: string, password: string) {
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
}

const csvFile = (name: string, lines: string[]) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(lines.join('\r\n'), 'utf8'),
});

test('sin sesión, cualquier pantalla lleva a ingresar', async ({ page }) => {
  await page.goto('/barrios');
  await expect(page).toHaveURL(/\/ingresar$/);
  await expect(page.getByRole('heading', { name: 'Ingresar' })).toBeVisible();
  await shot(page, '01-ingresar');
});

test('una contraseña incorrecta muestra el motivo y no deja pasar', async ({ page }) => {
  await login(page, SUPER_ADMIN.email, 'no-es-la-clave');
  await expect(page.locator('.aviso.error')).toHaveText('Correo o contraseña incorrectos');
  await expect(page).toHaveURL(/\/ingresar$/);
});

test('la plataforma crea el barrio, da de alta a su administradora y genera el enlace de activación', async ({ page }) => {
  await login(page, SUPER_ADMIN.email, SUPER_ADMIN.password);
  await expect(page.getByRole('heading', { name: 'Barrios', level: 1 })).toBeVisible();
  await expect(page.getByText('Todavía no hay barrios')).toBeVisible();

  await page.getByLabel('Nombre').fill('Solar del Bosque');
  await page.getByRole('button', { name: 'Agregar barrio' }).click();
  await expect(page.getByRole('heading', { name: 'Usuarios', level: 1 })).toBeVisible();
  await expect(page.getByText('Todavía no hay usuarios en este barrio')).toBeVisible();

  await page.getByLabel('Nombre y apellido').fill(ADMIN.name);
  await page.getByLabel('Correo').fill(ADMIN.email);
  await page.getByLabel('Rol').selectOption({ label: 'Administrador del barrio' });
  await page.getByRole('button', { name: 'Agregar usuario' }).click();

  const row = page.getByRole('row', { name: new RegExp(ADMIN.name) });
  await expect(row).toContainText('Sin activar');
  await row.getByRole('button', { name: 'Generar enlace de activación' }).click();
  const link = page.locator('.codigo-enlace');
  await expect(link).toContainText('/activar?token=');
  activationUrl = (await link.textContent()) ?? '';
  await shot(page, '02-usuarios-enlace');

  await page.getByRole('button', { name: 'Salir' }).click();
  await expect(page).toHaveURL(/\/ingresar$/);
});

test('la administradora activa su cuenta con el enlace, que sirve una sola vez', async ({ page }) => {
  await page.goto(activationUrl);
  await page.getByLabel('Contraseña', { exact: true }).fill(ADMIN.password);
  await page.getByLabel('Repetí la contraseña').fill('otra cosa distinta');
  await page.getByRole('button', { name: 'Activar la cuenta' }).click();
  await expect(page.locator('.aviso.error')).toHaveText('Las dos contraseñas no coinciden.');

  await page.getByLabel('Repetí la contraseña').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Activar la cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Cuenta activada' })).toBeVisible();

  await page.goto(activationUrl);
  await page.getByLabel('Contraseña', { exact: true }).fill('un segundo intento largo');
  await page.getByLabel('Repetí la contraseña').fill('un segundo intento largo');
  await page.getByRole('button', { name: 'Activar la cuenta' }).click();
  await expect(page.locator('.aviso.error')).toContainText('El enlace no es válido o ya venció');
});

test.describe('con la sesión de la administradora del barrio', () => {
  // Ingresa una vez, con contraseña y código, y cada prueba sigue con esa sesión: un código de la
  // app no sirve dos veces, y pedir uno nuevo por prueba haría esperar al siguiente.
  const STATE = join(tmpdir(), 'surpass-e2e-marta.json');
  test.use({ storageState: STATE });

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: undefined });
    const page = await context.newPage();
    await login(page, ADMIN.email, ADMIN.password);
    await expect(page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
    await context.storageState({ path: STATE });
    await context.close();
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Padrón', level: 1 })).toBeVisible();
  });

  test('entra directo a su barrio y no ve la gestión de la plataforma', async ({ page }) => {
    await expect(page.locator('.lateral-barrio')).toContainText('Solar del Bosque');
    await expect(page.getByRole('navigation', { name: 'Secciones' }).getByRole('link')).toHaveText([
      'Movimientos',
      'Libro de novedades',
      'Paquetes',
      'Eventos del barrio',
      'Rondas',
      'Presentismo',
      'Infracciones',
      'Comunicados',
      'Votaciones',
      'Expensas',
      'Espacios comunes',
      'Pedidos y reclamos',
      'Reportes',
      'Padrón',
      'Obras',
      'Bloqueos',
      'Emergencias',
      'Usuarios',
      'Accesos y puestos',
      'Equipos',
      'Sectores',
      'Reglas de acceso',
      'Ajustes del barrio',
      'Auditoría',
    ]);
    await page.goto('/barrios');
    await expect(page.getByRole('heading', { name: 'Agregar un barrio' })).toHaveCount(0);
  });

  test('una planilla con errores muestra fila por fila qué corregir y no carga nada', async ({ page }) => {
    await page.getByRole('link', { name: 'Importar planilla' }).click();
    await page.getByLabel('Planilla de Excel o CSV').setInputFiles(
      csvFile('con-errores.csv', ['lote;nombre;documento;vinculo', '1;Ana Pérez;30123456;propietario', '2;Beto Díaz;12;inquilino']),
    );
    await expect(page.locator('.aviso.error')).toContainText('La planilla tiene 2 errores y no se importó nada');
    await expect(page.getByRole('row', { name: /Documento inválido/ })).toContainText('3');
    await expect(page.getByRole('button', { name: 'Confirmar la importación' })).toHaveCount(0);
    await shot(page, '03-importar-errores');

    await page.getByRole('link', { name: 'Volver al padrón' }).click();
    await expect(page.getByText('El padrón está vacío')).toBeVisible();
  });

  test('importa la planilla del barrio después de revisar el resumen', async ({ page }) => {
    await page.getByRole('link', { name: 'Importar planilla' }).click();
    await page.getByLabel('Planilla de Excel o CSV').setInputFiles(
      csvFile('padron.csv', [
        'lote;manzana;nombre;documento;vinculo;telefono;email;desde;hasta;patente;expensas',
        '12;Manzana 4;Ana Pérez;30.123.456;propietario;1155550000;ana@example.com;;;AB 123 CD;al día',
        '12;Manzana 4;Beto Pérez;31222333;conviviente;;;;;;',
        '15;Manzana 4;Carla Ruiz;28999888;inquilino;;;01/03/2026;28/02/2027;;',
        '20;Manzana 5;;;;;;;;;',
      ]),
    );
    await expect(page.getByRole('heading', { name: 'Esto es lo que se va a cargar' })).toBeVisible();
    // UF, personas, vínculos con UF y vehículos, en ese orden.
    await expect(page.locator('.resumen dd')).toHaveText([/^3/, /^3/, /^3/, /^1/]);
    await expect(page.getByText('Columnas que no se usan: expensas.')).toBeVisible();
    await shot(page, '04-importar-resumen');

    await page.getByRole('button', { name: 'Confirmar la importación' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Importación terminada.' })).toBeVisible();
    await page.getByRole('link', { name: 'Ver el padrón' }).click();

    await expect(page.getByText('3 UF y 3 personas vinculadas.')).toBeVisible();
    await expect(page.getByRole('row', { name: /^12 / })).toContainText('Manzana 4');
    await shot(page, '05-padron');
  });

  test('busca a una persona por nombre y llega a su UF', async ({ page }) => {
    await page.getByLabel('Buscar por UF, manzana, nombre o documento').fill('carla');
    const person = page.getByRole('row', { name: /Carla Ruiz/ });
    await expect(person).toContainText('28999888');
    await person.getByRole('link', { name: '15 (inquilino)' }).click();
    await expect(page.getByRole('heading', { name: 'UF 15' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Carla Ruiz/ })).toContainText('Del 01/03/2026 al 28/02/2027');
  });

  test('en la ficha de la UF agrega y quita personas, y suma vehículo y mascota', async ({ page }) => {
    await page.getByRole('link', { name: '12', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'UF 12' })).toBeVisible();
    await expect(page.locator('.patente')).toHaveText('AB123CD');

    const addPerson = page.getByRole('form', { name: 'Agregar persona' });
    await addPerson.getByLabel('Nombre y apellido').fill('Dora Empleada');
    await addPerson.getByLabel('Documento').fill('33.444.555');
    await addPerson.getByLabel('Vínculo').selectOption({ label: 'Empleado' });
    await addPerson.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(page.getByRole('row', { name: /Dora Empleada/ })).toContainText('33444555');

    // Un documento que ya está en el padrón se vincula a la persona existente en vez de duplicarla.
    await addPerson.getByLabel('Nombre y apellido').fill('Carla R.');
    await addPerson.getByLabel('Documento').fill('28999888');
    await addPerson.getByLabel('Vínculo').selectOption({ label: 'Conviviente' });
    await addPerson.getByRole('button', { name: 'Agregar persona' }).click();
    await expect(page.getByText('Ese documento ya estaba en el padrón como Carla Ruiz')).toBeVisible();
    await expect(page.getByRole('row', { name: /Carla Ruiz/ })).toContainText('Conviviente');

    const addVehicle = page.getByRole('form', { name: 'Agregar vehículo' });
    await addVehicle.getByLabel('Patente').fill('ac 456 de');
    await addVehicle.getByLabel('Marca y modelo').fill('Toyota Hilux');
    await addVehicle.getByRole('button', { name: 'Agregar vehículo' }).click();
    await expect(page.locator('.patente')).toHaveText(['AB123CD', 'AC456DE']);

    const addPet = page.getByRole('form', { name: 'Agregar mascota' });
    await addPet.getByLabel('Nombre').fill('Milo');
    await addPet.getByLabel('Especie o raza').fill('Labrador');
    await addPet.getByRole('button', { name: 'Agregar mascota' }).click();
    await expect(page.getByRole('row', { name: /Milo/ })).toContainText('Labrador');
    await shot(page, '06-lote');

    const dora = page.getByRole('row', { name: /Dora Empleada/ });
    await dora.getByRole('button', { name: 'Quitar de la UF' }).click();
    await dora.getByRole('button', { name: 'Sí, quitar a Dora Empleada' }).click();
    await expect(page.getByRole('row', { name: /Dora Empleada/ })).toHaveCount(0);

    const data = page.getByRole('form', { name: 'Datos de la UF' });
    await data.getByLabel('Estado').selectOption({ label: 'En obra' });
    await data.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByText('Cambios guardados')).toBeVisible();
    await expect(page.locator('.encabezado p')).toContainText('En obra');
  });

  test('agrega una UF a mano y rechaza un código repetido', async ({ page }) => {
    await page.getByRole('button', { name: 'Agregar UF' }).click();
    await page.getByLabel('UF', { exact: true }).fill('12');
    await page.getByRole('button', { name: 'Agregar UF' }).click();
    await expect(page.locator('.aviso.error')).toHaveText('Ya existe una UF con ese código');

    await page.getByLabel('UF', { exact: true }).fill('30');
    await page.getByLabel('Manzana', { exact: true }).fill('Manzana 7');
    await page.getByRole('button', { name: 'Agregar UF' }).click();
    await expect(page.getByRole('heading', { name: 'UF 30' })).toBeVisible();
    await expect(page.getByText('Esta UF no tiene personas vinculadas')).toBeVisible();
  });

  test('configura un acceso con su puesto de guardia', async ({ page }) => {
    await page.getByRole('link', { name: 'Accesos y puestos' }).click();
    await expect(page.getByText('Este barrio todavía no tiene accesos')).toBeVisible();
    await page.getByLabel('Nombre del acceso').fill('Portería principal');
    await page.getByRole('button', { name: 'Agregar acceso' }).click();

    const gate = page.getByRole('region', { name: 'Acceso Portería principal' });
    await expect(gate).toContainText('Sin puestos');
    await gate.getByLabel('Nombre del puesto nuevo en Portería principal').fill('Garita 1');
    await gate.getByRole('button', { name: 'Agregar puesto' }).click();
    await expect(gate.getByRole('listitem')).toContainText('Garita 1');
    await shot(page, '07-accesos');
  });

  test('da de alta a un guardia y después le quita el rol', async ({ page }) => {
    await page.getByRole('link', { name: 'Usuarios' }).click();
    await expect(page.getByRole('row', { name: new RegExp(ADMIN.name) })).toContainText('Activa');
    // Nadie se quita su propio rol: la fila propia no ofrece el botón.
    await expect(page.getByRole('row', { name: new RegExp(ADMIN.name) }).getByRole('button', { name: 'Quitar' })).toHaveCount(0);

    await page.getByLabel('Nombre y apellido').fill('Gustavo Guardia');
    await page.getByLabel('Correo').fill('gustavo@example.com');
    await page.getByLabel('Rol').selectOption({ label: 'Guardia' });
    await page.getByRole('button', { name: 'Agregar usuario' }).click();
    const guard = page.getByRole('row', { name: /Gustavo Guardia/ });
    await expect(guard).toContainText('Guardia');
    await shot(page, '08-usuarios');

    await guard.getByRole('button', { name: 'Quitar' }).click();
    await guard.getByRole('button', { name: 'Sí, quitar el rol a Gustavo Guardia' }).click();
    await expect(page.getByRole('row', { name: /Gustavo Guardia/ })).toHaveCount(0);
  });

  test('un barrio que no es suyo se muestra como inexistente', async ({ page }) => {
    await page.goto('/b/99999999-9999-4999-8999-999999999999/padron');
    await expect(page.getByRole('heading', { name: 'Esta página no existe o no tenés acceso' })).toBeVisible();
  });

  test('en un teléfono las pantallas entran en el ancho sin desplazarse de costado', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const sections = ['Padrón', 'Usuarios', 'Accesos y puestos'];
    for (const section of sections) {
      await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: section }).click();
      await expect(page.getByRole('heading', { name: section, level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `desborde horizontal en ${section}`).toBeLessThanOrEqual(0);
      await shot(page, `09-telefono-${section.split(' ')[0].toLowerCase()}`);
    }
  });

  test('al salir, la sesión deja de servir', async ({ page, request }) => {
    // El token que guardaba la cookie: alguien que lo hubiera copiado tampoco puede seguir.
    const token = (await page.context().cookies()).find((cookie) => cookie.name === 'surpass_session')?.value;
    const me = () => request.get(`${E2E_API_URL}/me`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await me()).status()).toBe(200);

    await page.getByRole('button', { name: 'Salir' }).click();
    await expect(page).toHaveURL(/\/ingresar$/);
    await page.goto('/barrios');
    await expect(page).toHaveURL(/\/ingresar$/);
    expect((await me()).status()).toBe(401);
  });
});
