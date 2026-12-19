export interface AppConfig {
  /** Conexión del rol sin privilegios de la API. */
  databaseUrl: string;
  jwtSecret: string;
  /** false apaga el log de Nest (pruebas). */
  logger?: false;
  /** Dirección pública de la API (https://…), adonde Mercado Pago manda los avisos de pago. */
  publicApiUrl?: string;
  /** Dirección de la API de Mercado Pago. Se cambia solo en pruebas. */
  mercadoPagoApiUrl?: string;
  /** Deja configurar el cobro simulado, para probar sin cuenta de Mercado Pago. */
  paymentsSimulator?: boolean;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  const jwtSecret = env.JWT_SECRET;
  if (!databaseUrl) throw new Error('Falta la variable DATABASE_URL');
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET debe estar definida y tener al menos 32 caracteres');
  }
  return {
    databaseUrl,
    jwtSecret,
    publicApiUrl: env.PUBLIC_API_URL?.replace(/\/+$/, '') || undefined,
    mercadoPagoApiUrl: env.MERCADOPAGO_API_URL || undefined,
    paymentsSimulator: env.PAYMENTS_SIMULATOR === '1',
  };
}
