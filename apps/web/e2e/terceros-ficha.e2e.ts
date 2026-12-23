import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { portrait } from './pictures';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Ficha de terceros, como la de OpenKey: la administración carga la tarea, la empresa y el CUIT de
 * un proveedor y sus papeles (certificado de antecedentes, licencia, monotributo) en PDF o foto.
 * La guardia lo busca, ve la tarea, el semáforo de comportamiento y los papeles, y anota cómo se
 * portó.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const NORA = { email: 'nora.terceros@example.com', name: 'Nora Terceros' };
const LUIS = { email: 'luis.terceros@example.com', name: 'Luis Portón' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const dayInAr = (offsetDays: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );
const shown = (iso: string) => iso.split('-').reverse().join('/');

const CERT_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
);

let communityId: string;
let uf70: string;
let nora: { context: BrowserContext; page: Page };
let luis: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  communityId = (await post('/communities', { name: 'Los Terceros del Lago' })).id;
  const base = `/communities/${communityId}`;
  const gate = await post(`${base}/gates`, { name: 'Portería' });
  await post(`${base}/gates/${gate.id}/posts`, { name: 'Garita Lago' });
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo;telefono',
      '70;Marta Lago;28777111;propietario;11 5555-7070',
      '70;Ernesto Parquero;29777222;proveedor;',
    ].join('\n'),
  });
  for (const [who, role] of [
    [NORA, 'community_admin'],
    [LUIS, 'guard'],
  ] as const) {
    const member = await post(`${base}/members`, { email: who.email, fullName: who.name, role });
    const link = await post(`${base}/members/${member.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
  }
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  uf70 = lots.find((l) => l.code === '70')!.id;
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
  await passSecondFactor(page, email);
  return { context, page };
}

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  nora = await session(browser, NORA.email);
  luis = await session(browser, LUIS.email);
});

test.afterAll(async () => {
  await nora?.context.close();
  await luis?.context.close();
});

test('la administración carga la tarea, la empresa y el CUIT del proveedor', async () => {
  const { page } = nora;
  await page.goto(`/b/${communityId}/padron/lotes/${uf70}`);
  await page.getByRole('row', { name: /Ernesto Parquero/ }).getByRole('button', { name: 'Corregir datos' }).click();
  const form = page.getByRole('form', { name: 'Corregir los datos de Ernesto Parquero' });
  await form.getByLabel('Tarea').selectOption({ label: 'Jardinería' });
  await form.getByLabel('Empresa').fill('Parques del Lago SRL');
  await form.getByLabel('CUIT').fill('20-29777222-3');
  await form.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(form).toHaveCount(0);

  // Al volver a abrirla, quedó todo.
  await page.getByRole('row', { name: /Ernesto Parquero/ }).getByRole('button', { name: 'Corregir datos' }).click();
  await expect(form.getByLabel('Tarea')).toHaveValue('gardener');
  await expect(form.getByLabel('Empresa')).toHaveValue('Parques del Lago SRL');
  await expect(form.getByLabel('CUIT')).toHaveValue('20-29777222-3');
});

test('carga el certificado de antecedentes en PDF y la licencia en foto: quedan los dos', async () => {
  const { page } = nora;
  const papers = page.getByRole('region', { name: 'Papeles de Ernesto Parquero' });
  await expect(papers).toContainText('Todavía no tiene ningún papel cargado.');
  const form = papers.getByRole('form', { name: 'Cargar un papel de Ernesto Parquero' });

  await form.getByLabel('Qué papel es').selectOption({ label: 'Certificado de antecedentes' });
  await form.getByLabel('Emitido el').fill(dayInAr(-12));
  await form.getByLabel('PDF o foto').setInputFiles({ name: 'antecedentes.pdf', mimeType: 'application/pdf', buffer: CERT_PDF });
  await expect(form).toContainText('Listo: antecedentes.pdf');
  await form.getByRole('button', { name: 'Guardar papel' }).click();
  await expect(form.getByRole('status')).toHaveText(
    `Se guardó el certificado de antecedentes: emitido el ${shown(dayInAr(-12))}.`,
  );

  await form.getByLabel('Qué papel es').selectOption({ label: 'Licencia de conducir' });
  await form.getByLabel('Vence el').fill(dayInAr(-2));
  await form.getByLabel('PDF o foto').setInputFiles({ name: 'licencia.png', mimeType: 'image/png', buffer: portrait() });
  await form.getByRole('button', { name: 'Guardar papel' }).click();
  await expect(form.getByRole('status')).toHaveText(`Se guardó la licencia de conducir: vence el ${shown(dayInAr(-2))}.`);

  const items = papers.getByRole('listitem');
  await expect(items).toHaveCount(2);
  const cert = items.filter({ hasText: 'Certificado de antecedentes' });
  await expect(cert).toContainText(`Emitido el ${shown(dayInAr(-12))}`);
  await expect(cert).toContainText('Lo cargó Nora Terceros');
  await expect(items.filter({ hasText: 'Licencia de conducir' })).toContainText(`Venció el ${shown(dayInAr(-2))}`);

  // El PDF se abre tal cual se subió.
  const href = await cert.getByRole('link', { name: /Ver PDF/ }).getAttribute('href');
  const file = await page.request.get(href!);
  expect(file.headers()['content-type']).toBe('application/pdf');
  expect(Buffer.compare(await file.body(), CERT_PDF)).toBe(0);
  await shot(page, '01-ficha-del-proveedor');
});

test('la administración deja una nota de comportamiento', async () => {
  const { page } = nora;
  const notes = page.getByRole('region', { name: 'Comportamiento de Ernesto Parquero' });
  await expect(notes).toContainText('Todavía no tiene notas.');
  const form = notes.getByRole('form', { name: 'Anotar el comportamiento de Ernesto Parquero' });
  await form.getByLabel('Bien').check();
  await form.getByLabel('Qué pasó').fill('Trabaja prolijo y avisa cuando se va');
  await form.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(form.getByRole('status')).toHaveText('Nota guardada.');
  await expect(notes.getByRole('listitem')).toContainText('Trabaja prolijo y avisa cuando se va');
});

test('la guardia lo busca y ve la tarea, el semáforo y los papeles; anota que llegó mal', async () => {
  const { page } = luis;
  await expect(page.getByRole('heading', { name: 'Puesto de guardia', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Tomar Garita Lago' }).click();
  await expect(page.getByRole('heading', { name: 'Garita Lago', level: 1 })).toBeVisible();
  await page.getByLabel('Quién entra o sale').fill('ernesto');
  await page.getByLabel('Quién entra o sale').press('Enter');
  const card = page.getByRole('article').filter({ hasText: 'Ernesto Parquero' });
  await expect(card).toContainText('Jardinería · Parques del Lago SRL');
  await expect(card).toContainText('Comportamiento: Bien');
  await expect(card).toContainText(`Antecedentes del ${shown(dayInAr(-12))}`);
  await expect(card).toContainText(`Licencia vencida el ${shown(dayInAr(-2))}`);

  await card.getByRole('button', { name: 'Comportamiento de Ernesto Parquero' }).click();
  const notes = card.getByRole('region', { name: 'Comportamiento de Ernesto Parquero' });
  await expect(notes.getByRole('listitem')).toContainText('Trabaja prolijo');
  const form = notes.getByRole('form', { name: 'Anotar el comportamiento de Ernesto Parquero' });
  await form.getByLabel('Mal').check();
  await form.getByLabel('Qué pasó').fill('Quiso entrar sin avisar por el carril de propietarios');
  await form.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(form.getByRole('status')).toHaveText('Nota guardada.');
  await expect(notes.getByRole('listitem').first()).toContainText('Quiso entrar sin avisar');
  await expect(notes.getByRole('listitem').first()).toContainText('Luis Portón');
  await shot(page, '02-guardia-anota-el-comportamiento');

  // Al buscarlo de nuevo, el semáforo es el de la última nota y se lee qué pasó.
  await page.getByLabel('Quién entra o sale').fill('ernesto parq');
  await page.getByLabel('Quién entra o sale').press('Enter');
  await expect(card).toContainText('Comportamiento: Mal');
  await expect(card).toContainText('«Quiso entrar sin avisar por el carril de propietarios» (Luis Portón');
  await shot(page, '03-puesto-con-semaforo');
});

test('a un residente no se le ofrecen notas de comportamiento en el puesto', async () => {
  const { page } = luis;
  await page.getByLabel('Quién entra o sale').fill('marta lago');
  await page.getByLabel('Quién entra o sale').press('Enter');
  const card = page.getByRole('article').filter({ hasText: 'Marta Lago' });
  await expect(card.getByRole('button', { name: 'Registrar salida de Marta Lago' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Comportamiento de Marta Lago' })).toHaveCount(0);
});
