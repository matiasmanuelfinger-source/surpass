import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { Public } from '../auth/current-user';
import { Database } from '../db/database';
import { MercadoPagoClient, validSignature } from './mercadopago';
import { creditIntent, intentOf, refundOnlinePayment, reverseOnlinePayment } from './online-credit';
import { settingsOf } from './online-payments.controller';
import { PaymentSecrets } from './payment-secrets';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVALID = 'Aviso sin firma válida';

/**
 * Avisos de pago de Mercado Pago, uno por barrio. Sin sesión: vale solo con la firma hecha con la
 * clave secreta del barrio. El aviso no dice si el pago se aprobó: SurPass lo pregunta a Mercado
 * Pago con el token del barrio y anota en la cuenta de la UF solo un pago aprobado, de este barrio
 * y por el monto exacto, una sola vez.
 */
/** Lo que dice Mercado Pago de un pago que ya no vale, y el motivo con que se anula. */
const UNDONE: Record<string, string> = {
  refunded: 'Mercado Pago devolvió el pago.',
  charged_back: 'Mercado Pago informó un contracargo.',
};

@Controller('public/payments/mercadopago')
export class MercadoPagoWebhookController {
  constructor(
    private readonly db: Database,
    private readonly secrets: PaymentSecrets,
    private readonly mercadoPago: MercadoPagoClient,
  ) {}

  @Public()
  @Post(':communityId')
  @HttpCode(200)
  async notify(
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: Record<string, unknown>,
    @Headers('x-signature') signature: string | undefined,
    @Headers('x-request-id') requestId: string | undefined,
    @Body() body: unknown,
  ) {
    const fromBody = (body as { data?: { id?: unknown } } | undefined)?.data?.id;
    const raw = query['data.id'] ?? fromBody;
    const dataId = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
    const type = query.type ?? query.topic ?? (body as { type?: unknown } | undefined)?.type;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(dataId)) throw new UnauthorizedException(INVALID);

    const credentials = await this.db.withCommunity(communityId, async (tx) => {
      const settings = await settingsOf(tx);
      if (settings?.provider !== 'mercadopago') return null;
      const secret = this.secrets.open(communityId, settings.webhook_secret_enc!);
      const accessToken = this.secrets.open(communityId, settings.access_token_enc!);
      return secret && accessToken ? { secret, accessToken } : null;
    });
    if (!credentials || !validSignature(credentials.secret, signature, requestId, dataId)) {
      throw new UnauthorizedException(INVALID);
    }
    if (type !== 'payment') return { received: true };

    const payment = await this.mercadoPago.payment(credentials.accessToken, dataId);
    const reference = payment?.externalReference;
    if (!payment || !reference || !UUID.test(reference)) return { received: true };
    const undone = UNDONE[payment.status];
    if (undone) {
      // Devuelto o contracargado: si el pago había entrado, se anula solo, una vez.
      await this.db.withCommunity(communityId, (tx) => reverseOnlinePayment(tx, communityId, payment.id, undone));
      return { received: true };
    }
    if (payment.status !== 'approved') return { received: true };
    if (payment.currency && payment.currency !== 'ARS') return { received: true };

    await this.db.withCommunity(communityId, async (tx) => {
      const intent = await intentOf(tx, reference);
      if (!intent || intent.provider !== 'mercadopago') return;
      if (Math.round(payment.amount * 100) !== Math.round(intent.amount * 100)) return;
      await creditIntent(tx, communityId, reference, {
        reference: `Mercado Pago ${payment.id}`,
        externalPaymentId: payment.id,
        actorUserId: null,
      });
      // Una devolución parcial: el pago sigue aprobado y lo devuelto vuelve a la deuda.
      if (payment.refunded > 0) await refundOnlinePayment(tx, communityId, payment.id, payment.refunded);
    });
    return { received: true };
  }
}
