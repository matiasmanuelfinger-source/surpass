import { defineConfig } from '@playwright/test';

/**
 * Pruebas de punta a punta del panel: navegador real contra la API compilada y la base
 * `surpass_e2e`, que se vacía al empezar. Requieren `pnpm build` antes.
 */
const API_PORT = 3100;
const WEB_PORT = 3101;
export const E2E_OWNER_URL =
  process.env.E2E_MIGRATION_DATABASE_URL ?? 'postgres://surpass:surpass@localhost:5432/surpass_e2e';
/** Dirección de la API bajo prueba, para preparar datos antes de un recorrido. */
export const E2E_API_URL = `http://localhost:${API_PORT}`;
const E2E_APP_URL = process.env.E2E_DATABASE_URL ?? 'postgres://surpass_api:surpass_api@localhost:5432/surpass_e2e';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  // Los administradores entran con doble factor y un código de la app no sirve dos veces: cuando
  // la misma persona vuelve a entrar enseguida, el recorrido espera el código siguiente (hasta 30 s).
  timeout: 90_000,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    trace: 'off',
    screenshot: 'only-on-failure',
    // El puesto de guardia saca fotos: el navegador de prueba usa una cámara simulada.
    permissions: ['camera'],
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  webServer: [
    {
      command: 'node ../api/dist/main.js',
      url: `${E2E_API_URL}/health`,
      env: {
        DATABASE_URL: E2E_APP_URL,
        JWT_SECRET: 'secreto-solo-para-pruebas-de-punta-a-punta',
        // El cobro en línea se prueba con pagos simulados: no hay cuenta de Mercado Pago.
        PAYMENTS_SIMULATOR: '1',
        PORT: String(API_PORT),
      },
      reuseExistingServer: false,
    },
    {
      command: `pnpm exec next start -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/ingresar`,
      env: { API_URL: E2E_API_URL },
      reuseExistingServer: false,
    },
  ],
});
