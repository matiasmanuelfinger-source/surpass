import { BadGatewayException, Inject, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { APP_CONFIG, AppConfig } from '../config';

const DEFAULT_API = 'https://api.mercadopago.com';
const TIMEOUT_MS = 10_000;

export interface MercadoPagoPayment {
  id: string;
  status: string;
  externalReference: string | null;
  amount: number;
  currency: string | null;
  /** Cuánto devolvió Mercado Pago de este pago, entre todas las devoluciones. Cero si nada. */
  refunded: number;
}

export interface PreferenceInput {
  intentId: string;
  title: string;
  amount: number;
  notificationUrl: string;
  backUrl: string;
}

/**
 * Lo poco que SurPass usa de Mercado Pago: armar el pago (Checkout Pro) y leer un pago cuando
 * llega su aviso. Cada barrio usa su propio access token.
 */
@Injectable()
export class MercadoPagoClient {
  private readonly baseUrl: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.baseUrl = (config.mercadoPagoApiUrl ?? DEFAULT_API).replace(/\/+$/, '');
  }

  async createPreference(accessToken: string, input: PreferenceInput): Promise<{ checkoutUrl: string }> {
    const https = input.backUrl.startsWith('https://');
    const expires = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const res = await this.call(accessToken, 'POST', '/checkout/preferences', {
      items: [{ id: input.intentId, title: input.title, quantity: 1, unit_price: input.amount, currency_id: 'ARS' }],
      external_reference: input.intentId,
      notification_url: input.notificationUrl,
      back_urls: { success: input.backUrl, pending: input.backUrl, failure: input.backUrl },
      // Mercado Pago vuelve solo al panel únicamente si la dirección es https.
      ...(https ? { auto_return: 'approved' } : {}),
      expires: true,
      expiration_date_to: expires,
    });
    if (res.status === 401 || res.status === 403) {
      throw new BadGatewayException(
        'Mercado Pago rechazó el access token del barrio: la administración tiene que revisarlo.',
      );
    }
    const body = (await res.json().catch(() => null)) as { init_point?: unknown } | null;
    if (!res.ok || typeof body?.init_point !== 'string') throw unavailable();
    return { checkoutUrl: body.init_point };
  }

  /** El pago, o null si Mercado Pago no lo conoce con ese token. */
  async payment(accessToken: string, paymentId: string): Promise<MercadoPagoPayment | null> {
    const res = await this.call(accessToken, 'GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
    if (res.status === 404 || res.status === 401 || res.status === 403) return null;
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !body) throw unavailable();
    return {
      id: String(body.id),
      status: String(body.status ?? ''),
      externalReference: typeof body.external_reference === 'string' ? body.external_reference : null,
      amount: Number(body.transaction_amount),
      currency: typeof body.currency_id === 'string' ? body.currency_id : null,
      refunded: Number(body.transaction_amount_refunded) > 0 ? Number(body.transaction_amount_refunded) : 0,
    };
  }

  private async call(accessToken: string, method: string, path: string, body?: unknown): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw unavailable();
    }
  }
}

const unavailable = () => new BadGatewayException('Mercado Pago no respondió. Probá de nuevo en un rato.');

/**
 * Verifica la firma de un aviso de Mercado Pago (encabezado x-signature: "ts=…,v1=…"): un HMAC
 * SHA-256 de "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" con la clave secreta del barrio.
 */
export function validSignature(
  secret: string,
  header: string | undefined,
  requestId: string | undefined,
  dataId: string,
): boolean {
  if (!header) return false;
  const parts = new Map(
    header.split(',').map((part) => {
      const [key, ...rest] = part.split('=');
      return [key.trim(), rest.join('=').trim()] as const;
    }),
  );
  const ts = parts.get('ts');
  const v1 = parts.get('v1');
  if (!ts || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  let manifest = `id:${dataId.toLowerCase()};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${ts};`;
  const expected = createHmac('sha256', secret).update(manifest).digest();
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}
