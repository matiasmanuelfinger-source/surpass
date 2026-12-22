import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Database, Tx } from '../db/database';
import { PushService } from './push.service';
import { residentUsers } from './recipients';

/** Cada cuánto se miran los comunicados programados que ya llegaron a su hora. */
const SWEEP_MS = 60_000;
/** Un comunicado programado que se publicó hace más que esto ya no avisa (la API estuvo apagada). */
const STALE = "interval '1 day'";

/**
 * Aviso al teléfono de cada comunicado. Uno de ahora avisa al publicarse; uno programado, cuando
 * llega su hora: la API mira cada minuto. `announcement_notices` anota los ya avisados, así
 * ninguno avisa dos veces. Uno retirado antes de su hora no avisa.
 */
@Injectable()
export class AnnouncementNotices implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Comunicados');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Database,
    private readonly push: PushService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      this.sweep().catch((err) => this.logger.warn(`No se pudieron revisar los comunicados: ${String(err)}`));
    }, SWEEP_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Avisa uno que acaba de publicarse, en la misma transacción que lo publica. */
  async announce(tx: Tx, communityId: string, announcementId: string): Promise<void> {
    const inserted = await tx.query(
      `insert into announcement_notices (announcement_id, community_id)
       select a.id, a.community_id from announcements a
        where a.id = $1 and a.publish_at <= now()
          and not exists (select 1 from announcement_withdrawals w where w.announcement_id = a.id)
       on conflict do nothing`,
      [announcementId],
    );
    if (inserted.rowCount !== 1) return;
    const { rows } = await tx.query<{ title: string; body: string }>('select title, body from announcements where id = $1', [
      announcementId,
    ]);
    const body = rows[0].body.replace(/\s+/g, ' ').trim();
    this.push.notifyAfter(tx, await residentUsers(tx, communityId), {
      title: `Comunicado: ${rows[0].title}`,
      body: body.length > 140 ? `${body.slice(0, 137)}…` : body,
      url: `/b/${communityId}/comunicados`,
      tag: `comunicado-${announcementId}`,
      topic: 'announcements',
    });
  }

  /** Avisa los programados que ya llegaron a su hora, barrio por barrio. */
  async sweep(): Promise<void> {
    const { rows: communities } = await this.db.query<{ id: string }>('select id from communities');
    for (const { id: communityId } of communities) {
      await this.db.withCommunity(communityId, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `select a.id from announcements a
            where a.publish_at <= now() and a.publish_at > now() - ${STALE}
              and not exists (select 1 from announcement_notices n where n.announcement_id = a.id)
              and not exists (select 1 from announcement_withdrawals w where w.announcement_id = a.id)
            order by a.publish_at`,
        );
        for (const a of rows) await this.announce(tx, communityId, a.id);
      });
    }
  }
}
