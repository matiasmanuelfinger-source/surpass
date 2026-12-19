import { APIRequestContext, Page, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { TOTP_PERIOD, base32Decode, stepOf, totpAt } from '../../api/src/auth/totp';

/**
 * Doble factor en los recorridos: los administradores lo tienen obligatorio, así que cada recorrido
 * lo activa y lo usa como lo haría una persona con la app en el teléfono. Las claves de las apps
 * (y las sesiones de la API que arman los datos) se guardan en un archivo, porque los recorridos
 * corren en procesos distintos. Un código no sirve dos veces: si el de ahora ya se usó, se espera
 * al siguiente, como haría la persona.
 */
const STORE = join(tmpdir(), 'surpass-e2e-doble-factor.json');

type Store = Record<string, { secret?: string; lastStep?: number; token?: string }>;

const read = (): Store => (existsSync(STORE) ? (JSON.parse(readFileSync(STORE, 'utf8')) as Store) : {});
const update = (email: string, change: Store[string]) => {
  const store = read();
  store[email] = { ...store[email], ...change };
  writeFileSync(STORE, JSON.stringify(store));
};

/** Lo llama global-setup: la base empieza vacía, sin claves. */
export function resetSecondFactorStore(): void {
  writeFileSync(STORE, '{}');
}

export function rememberSecret(email: string, secret: string): void {
  update(email, { secret: secret.replace(/\s/g, ''), lastStep: undefined });
}

/** Código de la app de esa persona que todavía no se usó. */
export async function freshCode(email: string): Promise<string> {
  const entry = read()[email];
  if (!entry?.secret) throw new Error(`No hay clave de doble factor guardada para ${email}`);
  let step = stepOf();
  if (entry.lastStep !== undefined && step <= entry.lastStep) {
    const wait = (entry.lastStep + 1) * TOTP_PERIOD * 1000 - Date.now() + 200;
    await new Promise((resolve) => setTimeout(resolve, wait));
    step = stepOf();
  }
  update(email, { lastStep: step });
  return totpAt(base32Decode(entry.secret), step);
}

/**
 * Después de tocar «Ingresar»: si pide el código, lo escribe; si la cuenta tiene que activarlo,
 * lo activa con la clave que muestra la pantalla. Si el ingreso falló, no hace nada.
 */
export async function passSecondFactor(page: Page, email: string): Promise<void> {
  const code = page.getByLabel('Código', { exact: true });
  const failed = page.locator('.portada-formulario p[role=alert]');
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith('/ingresar') || (await code.isVisible()) || (await failed.isVisible()),
      {
        timeout: 15_000,
      },
    )
    .toBe(true);
  if (await code.isVisible()) {
    await code.fill(await freshCode(email));
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page).not.toHaveURL(/\/ingresar/);
  }
  if (new URL(page.url()).pathname === '/doble-factor') await enrollInPanel(page, email);
}

/** Activa el doble factor desde la pantalla, como la persona la primera vez. */
export async function enrollInPanel(page: Page, email: string): Promise<string[]> {
  const key = page.getByLabel('Clave para la app');
  await expect(key).toBeVisible();
  rememberSecret(email, (await key.textContent()) ?? '');
  await page.getByLabel('Escribí el código que muestra la app').fill(await freshCode(email));
  await page.getByRole('button', { name: 'Activar el doble factor' }).click();
  const codes = (
    await page.getByRole('list', { name: 'Códigos de recuperación' }).getByRole('listitem').allTextContents()
  ).map((c) => c.trim());
  await page.getByRole('button', { name: 'Ya los guardé, seguir' }).click();
  await expect(page).not.toHaveURL(/\/doble-factor/);
  return codes;
}

/**
 * Sesión de la API para armar datos, con el doble factor como corresponda. La sesión se reusa
 * mientras sirva, así no se gasta un código por recorrido.
 */
export async function apiToken(
  api: APIRequestContext,
  credentials: { email: string; password: string },
): Promise<string> {
  const cached = read()[credentials.email]?.token;
  if (cached) {
    const me = await api.get('/me', { headers: { Authorization: `Bearer ${cached}` } });
    if (me.ok()) return ensureEnrolled(api, credentials.email, cached, await me.json());
  }
  const res = await api.post('/auth/login', { data: credentials });
  expect(res.ok(), `ingreso de ${credentials.email}: ${await res.text()}`).toBe(true);
  const body = (await res.json()) as { accessToken?: string; secondFactor?: boolean; challenge?: string };
  let token = body.accessToken;
  if (body.secondFactor) {
    const second = await api.post('/auth/login/second-factor', {
      data: { challenge: body.challenge, code: await freshCode(credentials.email) },
    });
    expect(second.ok(), `código de ${credentials.email}: ${await second.text()}`).toBe(true);
    token = ((await second.json()) as { accessToken: string }).accessToken;
  }
  const me = await api.get('/me', { headers: { Authorization: `Bearer ${token}` } });
  return ensureEnrolled(api, credentials.email, token!, await me.json());
}

async function ensureEnrolled(
  api: APIRequestContext,
  email: string,
  token: string,
  me: { secondFactor: { required: boolean; enabled: boolean } },
): Promise<string> {
  if (me.secondFactor.required && !me.secondFactor.enabled) {
    const headers = { Authorization: `Bearer ${token}` };
    const setup = await api.post('/auth/second-factor/setup', { headers });
    expect(setup.ok(), await setup.text()).toBe(true);
    rememberSecret(email, ((await setup.json()) as { secret: string }).secret);
    const enabled = await api.post('/auth/second-factor/enable', { headers, data: { code: await freshCode(email) } });
    expect(enabled.ok(), await enabled.text()).toBe(true);
    token = ((await enabled.json()) as { accessToken: string }).accessToken;
  }
  update(email, { token });
  return token;
}
