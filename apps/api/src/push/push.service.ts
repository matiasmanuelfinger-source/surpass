import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';
import { Database } from '../db/database';
import { PushKeys, encryptPush } from './web-push';

export interface PushMessage {
  title: string;
  body: string;
  /** Pantalla del panel que se abre al tocar el aviso. */
  url: string;
  /** Un aviso nuevo con la misma etiqueta reemplaza al anterior en el teléfono. */
  tag: string;
}

/** Cuánto lo guarda el servicio si el teléfono está apagado: lo que dura una consulta. */
const TTL_SECONDS = 10 * 60;

@Injectable()
export class PushService {
  private readonly logger = new Logger('Avisos');

  constructor(
    private readonly db: Database,
    private readonly keys: PushKeys,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Manda el aviso a cada teléfono de esas personas con los avisos activados y la sesión con que
   * los activó todavía abierta. No se espera: lo que respondió la API ya está respondido. Si un
   * servicio dice que el teléfono ya no existe, se borra.
   */
  notify(userIds: string[], message: PushMessage): void {
    if (userIds.length === 0) return;
    this.send(userIds, message).catch((err) => this.logger.warn(`No se pudieron mandar avisos: ${String(err)}`));
  }

  private async send(userIds: string[], message: PushMessage): Promise<void> {
    const { rows } = await this.db.query<{ id: string; endpoint: string; p256dh: Buffer; auth: Buffer }>(
      `select s.id, s.endpoint, s.p256dh, s.auth
         from push_subscriptions s
         join users u on u.id = s.user_id and u.is_active and u.session_version = s.session_version
        where s.user_id = any($1::uuid[])
          and not exists (select 1 from revoked_sessions r where r.token_id = s.session_id)`,
      [userIds],
    );
    const plain = Buffer.from(JSON.stringify(message));
    const subject = this.config.publicApiUrl ?? 'mailto:soporte@surpass.com.ar';
    const doFetch = this.config.pushFetch ?? fetch;
    await Promise.all(
      rows.map(async (s) => {
        try {
          const res = await doFetch(s.endpoint, {
            method: 'POST',
            headers: {
              authorization: this.keys.authorization(s.endpoint, subject),
              'content-encoding': 'aes128gcm',
              'content-type': 'application/octet-stream',
              ttl: String(TTL_SECONDS),
              urgency: 'high',
            },
            body: encryptPush(plain, s.p256dh, s.auth),
            signal: AbortSignal.timeout(10_000),
          });
          if (res.status === 404 || res.status === 410) {
            await this.db.query('delete from push_subscriptions where id = $1', [s.id]);
          }
        } catch (err) {
          this.logger.warn(`Aviso no entregado: ${String(err)}`);
        }
      }),
    );
  }
}

/** Nombres de lo que se avisa, como los dice el panel. */
export const VISIT_LABEL: Record<string, string> = {
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
  provider: 'Proveedor',
};
export const EMERGENCY_LABEL: Record<string, string> = {
  medical: 'Médica',
  security: 'Seguridad',
  fire: 'Incendio',
  other: 'Otra',
};
