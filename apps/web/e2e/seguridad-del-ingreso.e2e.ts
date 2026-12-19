import { expect, request, test } from '@playwright/test';
import { SUPER_ADMIN } from './global-setup';
import { E2E_API_URL } from '../playwright.config';
import { apiToken, passSecondFactor } from './second-factor';

/**
 * Recorrido de la revisión de seguridad de la entrega 6: cinco contraseñas mal seguidas frenan
 * el ingreso de ese correo, y la pantalla lo dice.
 *
 * Usa una cuenta propia para no frenar a nadie de los otros recorridos. El nombre del archivo
 * importa: panel.e2e.ts tiene que correr primero, porque arranca con la plataforma sin barrios.
 */
const PASSWORD = 'una clave larga de prueba';
const VERA = { name: 'Vera Guardia', email: 'vera.ingreso@example.com' };

test.beforeAll(async () => {
  const api = await request.newContext({ baseURL: E2E_API_URL });
  const token = await apiToken(api, SUPER_ADMIN);
  const post = async (path: string, data: unknown) => {
    const res = await api.post(path, { data, headers: { Authorization: `Bearer ${token}` } });
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const community = await post('/communities', { name: 'Altos del Ingreso' });
  const base = `/communities/${community.id}`;
  const member = await post(`${base}/members`, { email: VERA.email, fullName: VERA.name, role: 'guard' });
  const link = await post(`${base}/members/${member.userId}/activation-link`, {});
  await post('/auth/activate', { token: link.token, password: PASSWORD });
  await api.dispose();
});

test('después de cinco contraseñas equivocadas el ingreso se frena, aunque llegue la correcta', async ({ page }) => {
  await page.goto('/ingresar');
  const tryWith = async (password: string) => {
    await page.getByLabel('Correo').fill(VERA.email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await passSecondFactor(page, VERA.email);
  };
  const error = page.locator('p[role=alert]');

  for (let attempt = 1; attempt <= 5; attempt++) {
    await tryWith(`equivocada ${attempt}`);
    await expect(error).toHaveText('Correo o contraseña incorrectos');
    // El mensaje se va al volver a enviar: esperar a que la pantalla quede lista para otro intento.
    await expect(page.getByRole('button', { name: 'Ingresar' })).toBeEnabled();
  }

  await tryWith(PASSWORD);
  await expect(error).toHaveText('Demasiados intentos fallidos. Esperá 15 minutos y probá de nuevo.');
  await expect(page).toHaveURL(/\/ingresar$/);
});
