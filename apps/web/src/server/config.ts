import { BffConfig } from './bff';

export function bffConfig(): BffConfig {
  // En producción la cookie de sesión viaja solo por HTTPS. Una instalación local sin HTTPS
  // (la PC de pruebas en una red interna) lo desactiva con SESSION_COOKIE_SECURE=false.
  const secure = process.env.SESSION_COOKIE_SECURE;
  return {
    apiUrl: (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    secureCookies: secure === undefined ? process.env.NODE_ENV === 'production' : secure !== 'false',
  };
}
