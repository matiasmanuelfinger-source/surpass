import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';
import { Database, Tx, afterCommit } from '../db/database';
import { PushKeys, encryptPush } from './web-push';

export interface PushMessage {
  title: string;
  body: string;
  /** Pantalla del panel que se abre al tocar el aviso. */
  url: string;
  /** Un aviso nuevo con la misma etiqueta reemplaza al anterior en el teléfono. */
  tag: string;
  /**
   * De qué se trata, para quien elige qué avisos recibe. Sin tema es un aviso que no se apaga
   * (la consulta de la guardia y las emergencias): llega con urgencia y vence pronto.
   */
  topic?: PushTopic;
}

/** Los avisos que cada persona puede apagar desde Mi cuenta. */
export const PUSH_TOPICS = ['parcels', 'requests', 'announcements', 'fees', 'bookings', 'polls', 'infractions', 'guard', 'insurance'] as const;
export type PushTopic = (typeof PUSH_TOPICS)[number];

/** Cuánto lo guarda el servicio si el teléfono está apagado: lo que dura una consulta. */
const URGENT_TTL_SECONDS = 10 * 60;
/** Un aviso de todos los días (un paquete, un comunicado) puede llegar cuando se prenda el teléfono. */
const TOPIC_TTL_SECONDS = 24 * 60 * 60;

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
    userIds = [...new Set(userIds)];
    if (userIds.length === 0) return;
    this.send(userIds, message).catch((err) => this.logger.warn(`No se pudieron mandar avisos: ${String(err)}`));
  }

  /** Igual que `notify`, pero recién cuando se confirma la transacción: si se deshace, no avisa. */
  notifyAfter(tx: Tx, userIds: string[], message: PushMessage): void {
    afterCommit(tx, () => this.notify(userIds, message));
  }

  private async send(userIds: string[], message: PushMessage): Promise<void> {
    const { rows } = await this.db.query<{ id: string; endpoint: string; p256dh: Buffer; auth: Buffer }>(
      `select s.id, s.endpoint, s.p256dh, s.auth
         from push_subscriptions s
         join users u on u.id = s.user_id and u.is_active and u.session_version = s.session_version
        where s.user_id = any($1::uuid[])
          and not exists (select 1 from revoked_sessions r where r.token_id = s.session_id)
          and not exists (select 1 from push_muted_topics m where m.user_id = s.user_id and m.topic = $2)`,
      [userIds, message.topic ?? null],
    );
    // Lo urgente queda en pantalla hasta que lo tocan; lo de todos los días se va solo.
    const { topic, ...shown } = message;
    const plain = Buffer.from(JSON.stringify({ ...shown, urgent: !topic }));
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
              ttl: String(message.topic ? TOPIC_TTL_SECONDS : URGENT_TTL_SECONDS),
              urgency: message.topic ? 'normal' : 'high',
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
