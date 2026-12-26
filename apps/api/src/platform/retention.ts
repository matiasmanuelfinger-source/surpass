import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { writeAudit } from '../audit/audit';
import { Database } from '../db/database';
import { ruleSql } from './access-rules';

/** Cada cuánto se mira. Una foto vencida puede quedar hasta una hora más; no importa. */
const SWEEP_MS = 60 * 60_000;
/** Cuántas se borran por vuelta, así una barrida grande no frena la base. */
const BATCH = 2000;

/**
 * Borra lo que pasó el plazo que eligió cada barrio: hoy, las fotos del puesto
 * (`movementPhotoDays`). Cada barrida que borra algo queda en la auditoría del barrio, sin usuario.
 * La base, por su lado, no deja borrar una foto que está dentro del plazo.
 */
@Injectable()
export class RetentionSweep implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Plazos de guardado');
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: Database) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    const run = () => this.sweep().catch((err) => this.logger.warn(`No se pudo borrar lo vencido: ${String(err)}`));
    this.timer = setInterval(run, SWEEP_MS);
    this.timer.unref();
    setTimeout(run, 60_000).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    const { rows: communities } = await this.db.query<{ id: string }>('select id from communities');
    for (const { id: communityId } of communities) {
      let more = true;
      while (more) {
        more = await this.db.withCommunity(communityId, async (tx) => {
          const { rows } = await tx.query<{ days: number; photos: number }>(
            `with days as (select ${ruleSql('movementPhotoDays', '$1::uuid')} as days),
                  gone as (
                    delete from movement_photos
                     where movement_id in (select p.movement_id from movement_photos p, days
                                            where p.community_id = $1
                                              and p.created_at < now() - make_interval(days => days.days)
                                            limit ${BATCH})
                    returning 1)
             select (select days from days) as days, (select count(*)::int from gone) as photos`,
            [communityId],
          );
          const { days, photos } = rows[0];
          if (photos === 0) return false;
          await writeAudit(tx, {
            actorUserId: null,
            communityId,
            action: 'retention.purge',
            entity: 'community',
            entityId: communityId,
            detail: { photos, days },
          });
          return photos === BATCH;
        });
      }
    }
  }
}
