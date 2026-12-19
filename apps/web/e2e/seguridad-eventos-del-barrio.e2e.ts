import { APIRequestContext, Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Eventos del barrio: los vecinos arman sus festejos desde el portal y la jefa de seguridad los ve
 * todos juntos para organizar la guardia: de qué UF, a qué hora, cuántos invitados y la lista. Sin
 * fechas ve de hoy a 30 días; para ver otros días elige el período.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero, porque arranca con la
 * plataforma sin ningún barrio.
 */
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'una clave larga de prueba';
const CHIEF = { email: 'jimena.eventos@example.com', name: 'Jimena Jefa' };
const SHOTS = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Hoy en Argentina, más o menos días (AAAA-MM-DD). */
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

let chief: { context: BrowserContext; page: Page };

async function seed(api: APIRequestContext) {
  const headers = { Authorization: `Bearer ${await apiToken(api, SUPER_ADMIN)}` };
  const post = async (path: string, data: unknown, as = headers) => {
    const res = await api.post(path, { data, headers: as });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const communityId = (await post('/communities', { name: 'Los Ceibos de los Festejos' })).id;
  const base = `/communities/${communityId}`;
  await post(`${base}/registry/import`, {
    csv: [
      'uf;nombre;documento;vinculo',
      '14;Flor Festejante;31444111;propietario',
      '15;Tito Asador;31444222;propietario',
    ].join('\n'),
  });
  const lots = (await get(`${base}/lots`)) as { id: string; code: string }[];
  const lot = (code: string) => lots.find((l) => l.code === code)!.id;

  /** Cuenta de vecino activada, y su token para armar eventos como lo haría desde el portal. */
  const resident = async (document: string, email: string) => {
    const persons = await get(`${base}/persons?search=${document}`);
    const access = await post(`${base}/members/residents`, { personId: persons[0].id, email });
    const link = await post(`${base}/members/${access.userId}/activation-link`, {});
    await post('/auth/activate', { token: link.token, password: PASSWORD });
    return { Authorization: `Bearer ${await apiToken(api, { email, password: PASSWORD })}` };
  };
  const flor = await resident('31444111', 'flor.eventos@example.com');
  const tito = await resident('31444222', 'tito.eventos@example.com');

  await post(
    `${base}/lots/${lot('14')}/events`,
    {
      title: 'Cumpleaños de Sofi',
      date: day(2),
      timeFrom: '20:00',
      timeUntil: '23:30',
      notes: 'Llegan en combi',
      guests: [{ fullName: 'Ana Invitada', documentNumber: '30111222' }, { fullName: 'Beto Invitado' }],
    },
    flor,
  );
  const asado = await post(
    `${base}/lots/${lot('15')}/events`,
    {
      title: 'Asado de egresados',
      date: day(5),
      timeFrom: '13:00',
      timeUntil: '18:00',
      guests: [{ fullName: 'Caro Amiga' }],
    },
    tito,
  );
  await post(`${base}/events/${asado.id}/cancel`, {}, tito);
  await post(
    `${base}/lots/${lot('15')}/events`,
    { title: 'Casamiento de Luli', date: day(45), timeFrom: '21:00', timeUntil: '04:00', guests: [] },
    tito,
  );

  const member = await post(`${base}/members`, { email: CHIEF.email, fullName: CHIEF.name, role: 'security_chief' });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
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

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  await seed(api);
  await api.dispose();
  chief = await session(browser, CHIEF.email);
});

test.afterAll(async () => {
  await chief?.context.close();
});

test('la jefa de seguridad ve los eventos que vienen, de todas las UF, con su lista', async () => {
  const { page } = chief;
  await nav(page).getByRole('link', { name: 'Eventos del barrio' }).click();
  await expect(page.getByRole('heading', { name: 'Eventos del barrio', level: 1 })).toBeVisible();
  await expect(page.getByText(`del ${ddmm(day())}`)).toBeVisible();

  const sofi = page.getByRole('row', { name: 'Evento Cumpleaños de Sofi, UF 14' });
  await expect(sofi).toContainText(ddmm(day(2)));
  await expect(sofi).toContainText('20:00 a 23:30');
  await expect(sofi).toContainText('Lo armó Flor Festejante');
  await expect(sofi).toContainText('Para la guardia: Llegan en combi');
  await expect(sofi).toContainText('Por empezar');
  await sofi.getByText('Ver la lista').click();
  await expect(sofi).toContainText('Ana Invitada · DNI 30.111.222');
  await expect(sofi).toContainText('Beto Invitado');

  const asado = page.getByRole('row', { name: 'Evento Asado de egresados, UF 15' });
  await expect(asado).toContainText('Cancelado');
  await expect(page.getByText('1 evento')).toBeVisible();
  await expect(page.getByText('sin contar 1 cancelado')).toBeVisible();

  // El casamiento es en 45 días: sin fechas no aparece.
  await expect(page.getByRole('row', { name: /Casamiento de Luli/ })).toHaveCount(0);
  await shot(page, '01-eventos-del-barrio');
});

test('eligiendo el período ve los más lejanos, y un período al revés dice por qué', async () => {
  const { page } = chief;
  await page.getByLabel('Desde').fill(day(40));
  await page.getByLabel('Hasta').fill(day(50));
  await page.getByRole('button', { name: 'Ver' }).click();
  const boda = page.getByRole('row', { name: 'Evento Casamiento de Luli, UF 15' });
  await expect(boda).toContainText('21:00 a 04:00');
  await expect(boda).not.toContainText('Ver la lista');
  await expect(page.getByRole('row', { name: /Cumpleaños de Sofi/ })).toHaveCount(0);

  await page.getByLabel('Desde').fill(day(50));
  await page.getByLabel('Hasta').fill(day(40));
  await page.getByRole('button', { name: 'Ver' }).click();
  await expect(page.locator('p.aviso.error')).toContainText('El período está al revés');
});
