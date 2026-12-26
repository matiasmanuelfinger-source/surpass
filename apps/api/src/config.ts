import { MailConfig, mailFromEnv } from './mail/mail-config';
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
  /**
   * Exige el doble factor a quienes administran (super admin, organización, barrio). Se lee solo
   * desde el código, nunca del entorno: el servidor lo exige siempre. Las pruebas de la API lo
   * apagan, salvo las del doble factor.
   */
  requireSecondFactor?: boolean;
  /**
   * Hay un proxy de confianza adelante (el servidor con HTTPS) que informa la dirección de red de
   * quien pide en `X-Surpass-Client-Ip`. Solo así la API la mira: sin ese proxy, cualquiera podría
   * escribir el encabezado.
   */
  trustClientIp?: boolean;
  /** Con qué se llama a los servicios de avisos (Web Push). Se cambia solo en pruebas. */
  pushFetch?: typeof fetch;
  /** Correo saliente (SMTP). Sin esto, los enlaces se mandan a mano por WhatsApp. */
  mail?: MailConfig;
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
    trustClientIp: env.TRUST_CLIENT_IP === '1',
    mail: mailFromEnv(env),
  };
}
