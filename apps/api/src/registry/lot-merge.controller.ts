import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { lock } from '../guard/visit-data';
import { workState } from '../works/work-data';
import { WRITE, requireLot } from './registry.controller';

const mergeSchema = z.object({ absorbedId: z.string().uuid() }).strict();

/** Hoy en la Argentina, como lo cuenta la base. */
const TODAY = `(now() at time zone 'America/Argentina/Buenos_Aires')::date`;

/** Lo que tiene que estar resuelto en la UF que se une, con lo que se le dice a la administración. */
const BLOCKERS: { sql: string; message: string }[] = [
  {
    sql: `select 1 from emergencies e where e.lot_id = $1
           and not exists (select 1 from emergency_closures c where c.emergency_id = e.id)`,
    message: 'tiene una emergencia abierta.',
  },
  {
    sql: `select 1 from works w where w.lot_id = $1 and ${workState('w')} in ('active', 'upcoming')`,
    message: 'tiene una obra en curso o por empezar. Dala por terminada antes de unirla.',
  },
  {
    sql: `select 1 from events e where e.lot_id = $1 and e.cancelled_at is null and e.ends_at > now()`,
    message: 'tiene un evento por venir. Cancelalo o esperá a que termine antes de unirla.',
  },
  {
    sql: `select 1 from amenity_bookings b where b.lot_id = $1 and b.cancelled_at is null and b.ends_at > now()`,
    message: 'tiene una reserva por venir. Cancelala antes de unirla.',
  },
  {
    sql: `select 1 from infractions i where i.lot_id = $1
           and not exists (select 1 from infraction_decisions d where d.infraction_id = i.id)`,
    message: 'tiene un acta sin resolver.',
  },
  {
    sql: `select 1 from payment_reports r where r.lot_id = $1
           and not exists (select 1 from payment_report_reviews v where v.report_id = r.id)`,
    message: 'tiene un pago informado sin revisar.',
  },
  {
    sql: `select 1 from sector_blocks b where b.lot_id = $1
           and (b.valid_until is null or b.valid_until >= ${TODAY})
           and not exists (select 1 from sector_block_lifts l where l.block_id = b.id)`,
    message: 'tiene un bloqueo de sector vigente. Levantalo antes de unirla.',
  },
];

/** Un alquiler que rige hoy o que empieza más adelante. */
const RENTED = `select 1 from lot_links t where t.lot_id = $1 and t.kind = 'tenant'
                  and (t.valid_until is null or t.valid_until >= ${TODAY})`;

/**
 * Unir dos UF, cuando alguien compra la de al lado y las junta. La que queda se lleva la gente
 * (con su grupo familiar), los vehículos, las mascotas, las invitaciones vigentes, el saldo de
 * expensas y el coeficiente. La otra no se borra: queda dada de baja y apunta a la que queda, y lo
 * ya registrado la sigue nombrando.
 */
@Controller('communities/:communityId/lots/:lotId/merge')
export class LotMergeController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Post()
  @HttpCode(201)
  async merge(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const { absorbedId } = parseBody(mergeSchema, body);
    if (absorbedId === lotId) throw new BadRequestException('Elegí dos UF distintas.');
    return this.db.withCommunity(communityId, async (tx) => {
      // Siempre en el mismo orden, así dos uniones cruzadas no se traban.
      for (const id of [lotId, absorbedId].sort()) await lock(tx, `lot:${id}`);
      const keep = await requireLot(tx, lotId);
      const absorbed = await requireLot(tx, absorbedId);
      for (const lot of [absorbed, keep]) {
        if (lot.retiredAt) throw new ConflictException(`La UF ${lot.code} está dada de baja.`);
      }
      for (const lot of [absorbed, keep]) {
        if ((await tx.query(RENTED, [lot.id])).rows[0]) {
          throw new ConflictException(`La UF ${lot.code} está alquilada. Una UF no se une mientras rige un alquiler.`);
        }
      }
      for (const blocker of BLOCKERS) {
        if ((await tx.query(blocker.sql, [absorbedId])).rows[0]) {
          throw new ConflictException(`La UF ${absorbed.code} ${blocker.message}`);
        }
      }

      const links = await moveLinks(tx, absorbedId, lotId);
      const vehicles = await tx.query('update vehicles set lot_id = $2 where lot_id = $1', [absorbedId, lotId]);
      const pets = await tx.query('update pets set lot_id = $2 where lot_id = $1', [absorbedId, lotId]);
      // Las invitaciones que todavía sirven siguen sirviendo: quien las creó ahora vive en la que queda.
      const authorizations = await tx.query(
        `update authorizations set lot_id = $2
          where lot_id = $1 and revoked_at is null and (valid_until is null or valid_until >= ${TODAY})`,
        [absorbedId, lotId],
      );
      const balance = await moveBalance(tx, user, communityId, absorbed, keep);
      await tx.query(
        `update lots k set fee_share = case when k.fee_share is null and a.fee_share is null then null
                                            else coalesce(k.fee_share, 0) + coalesce(a.fee_share, 0) end,
                     area_m2 = case when k.area_m2 is null and a.area_m2 is null then null
                                    else coalesce(k.area_m2, 0) + coalesce(a.area_m2, 0) end
           from lots a where k.id = $1 and a.id = $2`,
        [lotId, absorbedId],
      );
      await tx.query(
        `update lots set fee_share = null, area_m2 = null, retired_at = now(), retired_reason = $2, merged_into = $3 where id = $1`,
        [absorbedId, `Unida a la UF ${keep.code}`, lotId],
      );

      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'lot.merge',
        entity: 'lot',
        entityId: lotId,
        detail: {
          code: keep.code,
          absorbedId,
          absorbedCode: absorbed.code,
          links,
          vehicles: vehicles.rowCount ?? 0,
          pets: pets.rowCount ?? 0,
          authorizations: authorizations.rowCount ?? 0,
          balance,
        },
      });
      return requireLot(tx, lotId);
    });
  }
}

/**
 * Pasa los vínculos de una UF a la otra. Si alguien ya tiene el mismo vínculo con la que queda,
 * queda ese y su grupo familiar pasa a él. Los titulares van antes que su grupo, porque la base
 * pide que el grupo sea de la misma UF que su titular.
 */
async function moveLinks(tx: Tx, fromLot: string, toLot: string): Promise<number> {
  const repeated = await tx.query<{ dup: string; kept: string }>(
    `select d.id as dup, k.id as kept from lot_links d
       join lot_links k on k.lot_id = $2 and k.person_id = d.person_id and k.kind = d.kind
      where d.lot_id = $1`,
    [fromLot, toLot],
  );
  for (const { dup, kept } of repeated.rows) {
    await tx.query('update lot_links set lot_id = $3, household_link_id = $2 where household_link_id = $1', [
      dup,
      kept,
      toLot,
    ]);
    await tx.query('delete from lot_links where id = $1', [dup]);
  }
  const heads = await tx.query('update lot_links set lot_id = $2 where lot_id = $1 and household_link_id is null', [
    fromLot,
    toLot,
  ]);
  const members = await tx.query('update lot_links set lot_id = $2 where lot_id = $1', [fromLot, toLot]);
  return (heads.rowCount ?? 0) + (members.rowCount ?? 0) + repeated.rows.length;
}

/** El saldo de la UF que se une pasa a la que queda: un movimiento en cada cuenta. */
async function moveBalance(
  tx: Tx,
  user: AuthUser,
  communityId: string,
  absorbed: { id: string; code: string },
  keep: { id: string; code: string },
): Promise<number> {
  const { rows } = await tx.query<{ balance: string }>(
    'select coalesce(sum(amount), 0)::numeric(12, 2)::text as balance from ledger_entries where lot_id = $1',
    [absorbed.id],
  );
  const balance = Number(rows[0].balance);
  if (balance === 0) return 0;
  await tx.query(
    `insert into ledger_entries (community_id, lot_id, kind, amount, concept, related_lot_id, created_by, created_by_name)
     values ($1, $2, 'transfer', -($4::numeric), $5, $3, $7, $8),
            ($1, $3, 'transfer', $4::numeric, $6, $2, $7, $8)`,
    [
      communityId,
      absorbed.id,
      keep.id,
      rows[0].balance,
      `Saldo pasado a la UF ${keep.code}`,
      `Saldo de la UF ${absorbed.code}, unida`,
      user.id,
      user.fullName,
    ],
  );
  return balance;
}
