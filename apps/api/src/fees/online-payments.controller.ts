import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { APP_CONFIG, AppConfig } from '../config';
import { Database, Tx } from '../db/database';
import { lock } from '../guard/visit-data';
import { MercadoPagoClient } from './mercadopago';
import { creditIntent, intentOf } from './online-credit';
import { PaymentSecrets } from './payment-secrets';

const required = (message: string) =>
  z
    .string()
    .trim()
    .max(300)
    .default('')
    .refine((v) => v !== '', message);

const settingsSchema = z.discriminatedUnion('provider', [
  z
    .object({
      provider: z.literal('mercadopago'),
      accessToken: required('Pegá el access token de Mercado Pago.'),
      webhookSecret: required('Pegá la clave secreta de los avisos.'),
    })
    .strict(),
  z.object({ provider: z.literal('simulator') }).strict(),
  z.object({ provider: z.literal('off') }).strict(),
]);

const checkoutSchema = z
  .object({
    lotId: z.string().uuid(),
    // La dirección del panel desde donde paga el vecino, para que Mercado Pago lo traiga de vuelta.
    returnTo: z
      .string()
      .max(300)
      .refine((v) => /^https?:\/\//.test(v) && URL.canParse(v), 'Esa dirección del panel no es válida.'),
    // Cuánto paga: una parte del saldo, hasta el saldo. Sin monto, paga el saldo completo.
    amount: z
      .number({ message: 'Escribí el monto como un número.' })
      .positive('El monto tiene que ser mayor que cero.')
      .refine((v) => Math.round(v * 100) === v * 100, 'El monto va con hasta dos decimales.')
      .optional(),
  })
  .strict();

export type Provider = 'mercadopago' | 'simulator';

export interface SettingsRow {
  provider: Provider;
  access_token_enc: Buffer | null;
  webhook_secret_enc: Buffer | null;
  token_hint: string | null;
}

export async function settingsOf(tx: Tx): Promise<SettingsRow | undefined> {
  const { rows } = await tx.query<SettingsRow>(
    'select provider, access_token_enc, webhook_secret_enc, token_hint from online_payment_settings',
  );
  return rows[0];
}

export const webhookPath = (communityId: string) => `/public/payments/mercadopago/${communityId}`;

/**
 * Cobro de expensas en línea. La administración elige cómo cobra el barrio (su cuenta de Mercado
 * Pago o, para probar, el cobro simulado); el vecino paga el saldo de su UF.
 */
@Controller('communities/:communityId/fees')
export class OnlinePaymentsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly secrets: PaymentSecrets,
    private readonly mercadoPago: MercadoPagoClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private view(communityId: string, row: SettingsRow | undefined) {
    return {
      provider: row?.provider ?? null,
      tokenHint: row?.token_hint ?? null,
      webhookUrl: this.config.publicApiUrl ? `${this.config.publicApiUrl}${webhookPath(communityId)}` : null,
      simulatorAvailable: this.config.paymentsSimulator === true,
    };
  }

  @Get('online')
  async settings(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, async (tx) => this.view(communityId, await settingsOf(tx)));
  }

  /** Si el barrio cobra en línea y con qué, para que el vecino vea el botón de pagar. */
  @Get('online/available')
  async available(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const settings = await settingsOf(tx);
      const usable = settings && (settings.provider === 'mercadopago' || this.config.paymentsSimulator);
      return { provider: usable ? settings.provider : null };
    });
  }

  @Put('online')
  async configure(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'community.configure', communityId);
    const input = parseBody(settingsSchema, body);
    if (input.provider === 'mercadopago' && !this.config.publicApiUrl) {
      throw new ConflictException(
        'Para cobrar con Mercado Pago, SurPass tiene que estar publicado en internet: falta su dirección pública.',
      );
    }
    if (input.provider === 'simulator' && !this.config.paymentsSimulator) {
      throw new ConflictException('El cobro simulado está apagado en esta instalación.');
    }
    return this.db.withCommunity(communityId, async (tx) => {
      if (input.provider === 'off') {
        await tx.query('delete from online_payment_settings');
      } else {
        const real = input.provider === 'mercadopago' ? input : null;
        await tx.query(
          `insert into online_payment_settings (community_id, provider, access_token_enc, webhook_secret_enc, token_hint, updated_by)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (community_id) do update
              set provider = excluded.provider, access_token_enc = excluded.access_token_enc,
                  webhook_secret_enc = excluded.webhook_secret_enc, token_hint = excluded.token_hint,
                  updated_by = excluded.updated_by, updated_at = now()`,
          [
            communityId,
            input.provider,
            real ? this.secrets.seal(communityId, real.accessToken) : null,
            real ? this.secrets.seal(communityId, real.webhookSecret) : null,
            real ? `…${real.accessToken.slice(-4)}` : null,
            user.id,
          ],
        );
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fees.online_settings',
        entity: 'community',
        entityId: communityId,
        detail: { provider: input.provider },
      });
      return this.view(communityId, await settingsOf(tx));
    });
  }

  /** El vecino paga el saldo de su UF: SurPass arma el pago y devuelve adónde ir a pagarlo. */
  @Post('checkout')
  @HttpCode(201)
  async checkout(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    const input = parseBody(checkoutSchema, body);
    const ready = await this.db.withCommunity(communityId, async (tx) => {
      if (!(await residentLink(tx, user.id, input.lotId))) {
        throw new NotFoundException('Esa UF no existe en este barrio.');
      }
      const settings = await settingsOf(tx);
      if (!settings || (settings.provider === 'simulator' && !this.config.paymentsSimulator)) {
        throw new ConflictException('El barrio todavía no cobra en línea.');
      }
      const { rows } = await tx.query<{ code: string; balance: number }>(
        `select l.code, coalesce((select sum(amount) from ledger_entries where lot_id = l.id), 0)::float8 as balance
           from lots l where l.id = $1`,
        [input.lotId],
      );
      if (rows[0].balance <= 0) throw new ConflictException('Tu UF no tiene saldo para pagar.');
      if (input.amount !== undefined && input.amount > rows[0].balance) {
        const money = rows[0].balance.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        throw new ConflictException(`No podés pagar más que el saldo de tu UF ($ ${money}).`);
      }
      let accessToken: string | null = null;
      if (settings.provider === 'mercadopago') {
        accessToken = this.secrets.open(communityId, settings.access_token_enc!);
        if (!accessToken) {
          throw new ConflictException(
            'Las credenciales de Mercado Pago del barrio no se pueden leer: la administración tiene que cargarlas de nuevo.',
          );
        }
      }
      const amount = input.amount ?? rows[0].balance;
      return { provider: settings.provider, accessToken, code: rows[0].code, amount, partial: amount < rows[0].balance };
    });

    const intentId = randomUUID();
    let checkoutUrl = `/b/${communityId}/expensas/pago-simulado/${intentId}`;
    if (ready.provider === 'mercadopago') {
      const origin = new URL(input.returnTo).origin;
      ({ checkoutUrl } = await this.mercadoPago.createPreference(ready.accessToken!, {
        intentId,
        title: `${ready.partial ? 'Pago a cuenta de las expensas' : 'Expensas'} de la UF ${ready.code}`,
        amount: ready.amount,
        notificationUrl: `${this.config.publicApiUrl}${webhookPath(communityId)}`,
        backUrl: `${origin}/b/${communityId}/expensas?pago=${intentId}`,
      }));
    }
    await this.db.withCommunity(communityId, async (tx) => {
      await tx.query(
        `insert into payment_intents (id, community_id, lot_id, amount, provider, created_by, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [intentId, communityId, input.lotId, ready.amount, ready.provider, user.id, user.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.checkout',
        entity: 'payment_intent',
        entityId: intentId,
        detail: { intentId, lotId: input.lotId, amount: ready.amount, provider: ready.provider, partial: ready.partial },
      });
    });
    return { intentId, amount: ready.amount, checkoutUrl };
  }

  /** Cómo quedó un pago que empezó la misma persona. */
  @Get('checkout/:intentId')
  async intent(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('intentId', ParseUUIDPipe) intentId: string,
  ) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const intent = await intentOf(tx, intentId);
      if (!intent || intent.createdBy !== user.id) throw new NotFoundException('Ese pago no existe.');
      const { createdBy: _createdBy, ...shown } = intent;
      return shown;
    });
  }

  /** Cobro simulado: el vecino aprueba en el panel lo que en Mercado Pago aprobaría pagando. */
  @Post('checkout/:intentId/simulate')
  @HttpCode(201)
  async simulate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('intentId', ParseUUIDPipe) intentId: string,
  ) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await lock(tx, `payment-intent:${intentId}`);
      const intent = await intentOf(tx, intentId);
      if (!intent || intent.createdBy !== user.id) throw new NotFoundException('Ese pago no existe.');
      if (intent.provider !== 'simulator') {
        throw new ConflictException('Este barrio cobra con Mercado Pago: el pago no se simula.');
      }
      if (!this.config.paymentsSimulator) {
        throw new ConflictException('El cobro simulado está apagado en esta instalación.');
      }
      if (intent.paid) throw new ConflictException('Ese pago ya entró.');
      await creditIntent(tx, communityId, intentId, {
        reference: 'Pago simulado',
        externalPaymentId: null,
        actorUserId: user.id,
      });
      const { createdBy: _createdBy, ...shown } = (await intentOf(tx, intentId))!;
      return shown;
    });
  }
}
