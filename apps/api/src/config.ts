export interface AppConfig {
  /** Conexión del rol sin privilegios de la API. */
  databaseUrl: string;
  jwtSecret: string;
  /** false apaga el log de Nest (pruebas). */
  logger?: false;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  const jwtSecret = env.JWT_SECRET;
  if (!databaseUrl) throw new Error('Falta la variable DATABASE_URL');
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET debe estar definida y tener al menos 32 caracteres');
  }
  return { databaseUrl, jwtSecret };
}
