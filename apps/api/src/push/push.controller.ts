import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentSession, CurrentUser } from '../auth/current-user';
import { Session } from '../auth/tokens';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { PushKeys, isP256PublicKey, isPushEndpoint } from './web-push';

const endpointField = z.string().min(1).max(2000);
const subscriptionSchema = z.object({
  endpoint: endpointField,
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
const removeSchema = z.object({ endpoint: endpointField });
const BAD_SERVICE = 'Ese servicio de avisos no es válido.';
const BAD_KEYS = 'Las claves del teléfono no son válidas.';

/**
 * Avisos con el teléfono bloqueado. Cada persona los activa y los apaga en sus propios teléfonos;
 * qué avisos le llegan lo deciden las reglas de cada pantalla (consulta, emergencia).
 */
@Controller('me/push')
export class PushController {
  constructor(
    private readonly db: Database,
    private readonly keys: PushKeys,
  ) {}

  /** La clave pública del servidor y si este teléfono ya tiene los avisos activados para esta persona. */
  @Get()
  async state(@CurrentUser() user: AuthUser, @Query('endpoint') endpoint?: string) {
    let subscribed = false;
    if (typeof endpoint === 'string' && endpoint !== '') {
      const { rows } = await this.db.query('select 1 from push_subscriptions where endpoint = $1 and user_id = $2', [
        endpoint,
        user.id,
      ]);
      subscribed = rows.length > 0;
    }
    return { publicKey: this.keys.publicKey.toString('base64url'), subscribed };
  }

  /**
   * Activa los avisos en este teléfono. Si el teléfono los tenía activados para otra persona (otra
   * cuenta ingresó en el mismo navegador), pasan a esta.
   */
  @Post('subscriptions')
  @HttpCode(204)
  async subscribe(@CurrentUser() user: AuthUser, @CurrentSession() session: Session, @Body() body: unknown) {
    const input = parseBody(subscriptionSchema, body);
    if (!isPushEndpoint(input.endpoint)) throw new BadRequestException(BAD_SERVICE);
    const p256dh = Buffer.from(input.keys.p256dh, 'base64url');
    const auth = Buffer.from(input.keys.auth, 'base64url');
    if (!isP256PublicKey(p256dh) || auth.length !== 16) throw new BadRequestException(BAD_KEYS);
    await this.db.transaction(async (tx) => {
      await tx.query('delete from push_subscriptions where endpoint = $1', [input.endpoint]);
      await tx.query(
        `insert into push_subscriptions (user_id, endpoint, p256dh, auth, session_id, session_version)
         values ($1, $2, $3, $4, $5, $6)`,
        [user.id, input.endpoint, p256dh, auth, session.tokenId, session.version],
      );
    });
  }

  /** Apaga los avisos en este teléfono. Solo los propios: el de otra persona no se toca. */
  @Post('subscriptions/remove')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { endpoint } = parseBody(removeSchema, body);
    await this.db.query('delete from push_subscriptions where endpoint = $1 and user_id = $2', [endpoint, user.id]);
  }
}
