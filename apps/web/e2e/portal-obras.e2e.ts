import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Obras en el portal: la propietaria ve la obra de su UF que cargó la administración, con el
 * personal y si cada uno puede entrar hoy; la obra de otra UF no la ve. Cuando la administración
 * la da por terminada, la ve terminada con el motivo.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const PIA = { email: 'pia.obras@example.com' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Hoy en Argentina, más o menos días (AAAA-MM-DD). */
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

let pia: { context: BrowserContext; page: Page };
let closeWork: () => Promise<void>;

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const communityId = (await post('/communities', { name: 'Las Casuarinas de las Obras' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo',
      '7;Pía Propietaria;29888111;propietario',
      '8;Otro Vecino;29888222;propietario',
    ].join('\n'),
  });
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  const lot = (code: string) => lots.find((l) => l.code === code)!.id;
  const work = (lotId: string, description: string) =>
    post(`${base}/works`, {
      lotId,
      description,
      contractor: 'Constructora del Sur',
      managerName: 'Carlos Capataz',
      managerPhone: '11 5555-2020',
      validFrom: day(),
      validUntil: day(60),
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      timeFrom: '00:00',
      timeUntil: '23:59',
    });
  const mine = await work(lot('7'), 'Ampliación del quincho');
  await post(`${base}/works/${mine.id}/workers`, {
    fullName: 'Beto Albañil',
    documentNumber: '30111222',
    insuranceUntil: day(30),
  });
  await work(lot('8'), 'Pileta del vecino');
  closeWork = async () => {
    const res = await api.post(`${base}/works/${mine.id}/close`, {
      data: { reason: 'Se terminó antes de lo previsto' },
      headers,
    });
    expect(res.ok(), await res.text()).toBe(true);
  };

  const persons = await get(`${base}/persons?search=29888111`);
  const access = await post(`${base}/members/residents`, { personId: persons[0].id, email: PIA.email });
  const link = await post(`${base}/members/${access.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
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

let api: APIRequestContext;
test.beforeAll(async ({ browser }) => {
  api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  pia = await session(browser, PIA.email);
});

test.afterAll(async () => {
  await pia?.context.close();
  await api?.dispose();
});

test('la propietaria ve la obra de su UF con el personal y si puede entrar hoy', async () => {
  const { page } = pia;
  await nav(page).getByRole('link', { name: 'Obras de mi UF' }).click();
  await expect(page.getByRole('heading', { name: 'Obras de mi UF', level: 1 })).toBeVisible();

  const work = page.getByRole('article', { name: 'Obra: Ampliación del quincho' });
  await expect(work).toContainText('UF 7: Ampliación del quincho');
  await expect(work).toContainText('En curso');
  await expect(work).toContainText('Constructora del Sur · responsable Carlos Capataz (11 5555-2020)');
  await expect(work).toContainText(`Del ${ddmm(day())} al ${ddmm(day(60))}`);
  const beto = work.getByRole('row', { name: /Beto Albañil/ });
  await expect(beto).toContainText(ddmm(day(30)));
  await expect(beto).toContainText('Puede entrar');
  // Sin documentos del personal: no hacen falta para seguir la obra.
  await expect(work).not.toContainText('30111222');
  await expect(work).not.toContainText('30.111.222');

  await expect(page.getByText('Pileta del vecino')).toHaveCount(0);
  await shot(page, '01-obras-de-mi-uf');
});

test('cuando la administración la da por terminada, la ve terminada con el motivo', async () => {
  const { page } = pia;
  await closeWork();
  await page.reload();
  const work = page.getByRole('article', { name: 'Obra: Ampliación del quincho' });
  await expect(work).toContainText('Terminada');
  await expect(work).toContainText('Se terminó antes de lo previsto');
  await expect(work.getByRole('row', { name: /Beto Albañil/ })).toContainText('La obra está terminada');
});
