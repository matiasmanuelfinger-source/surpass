import { Browser, BrowserContext, Page, expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Auditoría de la plataforma: el super admin ve lo que se hizo sin barrio (crear una empresa,
 * cambiar el precio de un plan), dicho en castellano, y lo filtra por persona. Lo que pasa adentro
 * de un barrio no aparece acá. La administración de un barrio no la ve.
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
const BARRIO = 'Los Aromos de la Auditoría';
const EMPRESA = 'Vigilancia del Plata SA';
const ADA = { name: 'Ada Auditada', email: 'ada.auditoria@example.com', role: 'community_admin' };

type Session = { context: BrowserContext; page: Page };
let root: Session;
let ada: Session;

async function session(browser: Browser, email: string, password: string) {
  const context = await browser.newContext({ locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  const page = await context.newPage();
  await page.goto('/ingresar');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await passSecondFactor(page, email);
  return { context, page };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones' });
const rows = (page: Page) => page.getByRole('table').getByRole('row');

test.beforeAll(async ({ browser }) => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  const token = await apiToken(api, SUPER_ADMIN);
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const org = await post('/organizations', { name: EMPRESA });
  const communityId = (await post('/communities', { name: BARRIO, organizationId: org.id })).id;
  const member = await post(`/communities/${communityId}/members`, {
    email: ADA.email,
    fullName: ADA.name,
    role: ADA.role,
  });
  const link = await post(`/communities/${communityId}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
  await api.dispose();

  root = await session(browser, SUPER_ADMIN.email, SUPER_ADMIN.password);
  ada = await session(browser, ADA.email, PASSWORD);
});

test.afterAll(async () => {
  await root?.context.close();
  await ada?.context.close();
});

test('el super admin ve en la auditoría de la plataforma la empresa que creó, en castellano', async () => {
  const { page } = root;
  await nav(page).getByRole('link', { name: 'Auditoría' }).click();
  await expect(page.getByRole('heading', { name: 'Auditoría de la plataforma', level: 1 })).toBeVisible();

  const org = rows(page).filter({ hasText: 'Creó una organización' }).filter({ hasText: EMPRESA });
  await expect(org).toHaveCount(1);
  await expect(org).toContainText('Nombre: ' + EMPRESA);
  await expect(org).toContainText('Soporte de Plataforma');
  // El alta del barrio se ve también acá; lo de adentro de un barrio, aunque lo haga el super admin,
  // está solo en la auditoría de ese barrio.
  const barrio = rows(page).filter({ hasText: 'Creó un barrio' }).filter({ hasText: BARRIO });
  await expect(barrio).toHaveCount(1);
  await expect(barrio).toContainText('Nombre: ' + BARRIO);
  await expect(rows(page).filter({ hasText: 'Dio de alta a un usuario' })).toHaveCount(0);
  await shot(page, '01-auditoria-plataforma');
});

test('el cambio de precio de un plan queda anotado con el monto, y se filtra por quién lo hizo', async () => {
  const { page } = root;
  await page.goto('/facturacion');
  const plan = page.getByRole('form', { name: 'Plan Accesos', exact: true });
  await plan.getByLabel('Precio por UF al mes').fill('1.234,50');
  await plan.getByRole('button', { name: 'Guardar el precio' }).click();
  await expect(plan.getByRole('status')).toContainText('Guardaste el precio del plan Accesos.');

  await nav(page).getByRole('link', { name: 'Auditoría' }).click();
  const price = rows(page).filter({ hasText: 'Cambió el precio de un plan de SurPass' }).first();
  await expect(price).toContainText('Plan: Accesos');
  await expect(price).toContainText('Precio por UF: $ 1.234,50');

  const filters = page.getByRole('form', { name: 'Filtrar la auditoría' });
  await filters.getByLabel('Quién lo hizo').fill('nadie con este nombre');
  await filters.getByRole('button', { name: 'Ver' }).click();
  await expect(page.getByText('No hay nada registrado con esos filtros')).toBeVisible();
  await filters.getByLabel('Quién lo hizo').fill('');
  await filters.getByRole('button', { name: 'Ver' }).click();
  await expect(rows(page).filter({ hasText: 'Creó una organización' }).filter({ hasText: EMPRESA })).toHaveCount(1);
  await shot(page, '02-auditoria-precio');

  // Por tipo de acción: solo los cambios de precio.
  await filters.getByLabel('Qué se hizo').selectOption({ label: 'Cambió el precio de un plan de SurPass' });
  await filters.getByRole('button', { name: 'Ver' }).click();
  await expect(page).toHaveURL(/accion=/);
  await expect(rows(page).filter({ hasText: 'Cambió el precio de un plan de SurPass' }).first()).toBeVisible();
  await expect(rows(page).filter({ hasText: 'Creó una organización' })).toHaveCount(0);
  await expect(filters.getByLabel('Qué se hizo')).toHaveValue('billing.plan_price');
  await shot(page, '03-auditoria-por-accion');
});

test('un período al revés no busca y dice por qué', async () => {
  const { page } = root;
  await page.goto('/auditoria?desde=2026-03-10&hasta=2026-03-01');
  await expect(page.locator('p.aviso.error')).toContainText('El período está al revés');
});

test('la administración de un barrio no ve la auditoría de la plataforma', async () => {
  const { page } = ada;
  await expect(nav(page).getByRole('link', { name: 'Auditoría', exact: true })).toBeVisible();
  await page.goto('/auditoria');
  await expect(page.getByRole('heading', { name: 'Auditoría de la plataforma' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Esta página no existe o no tenés acceso' })).toBeVisible();
});
