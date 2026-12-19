import {
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { localToday } from '../authorizations/validity';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { isoDate } from '../registry/registry.controller';
import { AUDIENCE_KINDS, RESIDENTS, audienceText, sectorBlockIsActive } from './sector-rules';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');
const DAY_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

const sectorSchema = z
  .object({
    name: z.string().trim().min(1, 'Escribí el nombre del sector.').max(80),
    audience: z
      .array(z.enum(AUDIENCE_KINDS))
      .min(1, 'Elegí quiénes entran.')
      .default([...RESIDENTS] as (typeof AUDIENCE_KINDS)[number][])
      .transform((v) => AUDIENCE_KINDS.filter((k) => v.includes(k))),
    days: z
      .array(z.number().int().min(0).max(6))
      .min(1, 'Elegí al menos un día.')
      .default([0, 1, 2, 3, 4, 5, 6])
      .transform((v) => [...new Set(v)].sort()),
    opensAt: time.nullish().transform((v) => v ?? null),
    closesAt: time.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine((v) => (v.opensAt === null) === (v.closesAt === null), {
    path: ['closesAt'],
    message: 'Poné la hora en que abre y la hora en que cierra, o ninguna de las dos para todo el día.',
  })
  .refine((v) => v.opensAt === null || v.opensAt !== v.closesAt, {
    path: ['closesAt'],
    message: 'Abre y cierra a la misma hora: para todo el día dejá las dos vacías.',
  });
type SectorInput = z.infer<typeof sectorSchema>;

const reason = z.string().trim().min(1, 'Escribí el motivo').max(300);
const blockSchema = z
  .object({
    personId: z.string().uuid().nullish().transform((v) => v ?? null),
    lotId: z.string().uuid().nullish().transform((v) => v ?? null),
    reason,
    validUntil: isoDate.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine((v) => (v.personId === null) !== (v.lotId === null), {
    path: ['personId'],
    message: 'Elegí a una persona del padrón o una UF, una de las dos.',
  })
  .refine((v) => v.validUntil === null || v.validUntil >= localToday(), {
    path: ['validUntil'],
    message: 'La fecha de fin no puede ser anterior a hoy',
  });
const liftSchema = z.object({ reason }).strict();

const SECTOR_SELECT = `
  select s.id, s.name, s.audience, s.days, to_char(s.opens_at, 'HH24:MI') as "opensAt",
         to_char(s.closes_at, 'HH24:MI') as "closesAt", s.created_at as "createdAt", s.retired_at as "retiredAt",
         coalesce((select json_agg(json_build_object('id', d.id, 'name', d.name, 'kind', d.kind, 'brand', d.brand,
                                                     'direction', d.direction, 'retiredAt', d.retired_at)
                                   order by d.retired_at nulls first, d.direction, d.name)
                     from devices d where d.sector_id = s.id), '[]') as devices,
         (select count(*)::int from sector_blocks b where b.sector_id = s.id and ${sectorBlockIsActive('b')})
           as "activeBlocks"
    from sectors s`;

const BLOCK_SELECT = `
  select b.id, b.sector_id as "sectorId", b.person_id as "personId", p.full_name as "fullName", b.lot_id as "lotId",
         l.code as "lotCode", b.reason, to_char(b.valid_until, 'YYYY-MM-DD') as "validUntil",
         b.created_by_name as "createdByName", b.created_at as "createdAt",
         case when x.id is not null then 'lifted' when ${sectorBlockIsActive('b')} then 'active' else 'expired' end
           as state,
         x.lifted_by_name as "liftedByName", x.reason as "liftReason", x.created_at as "liftedAt"
    from sector_blocks b
    left join persons p on p.id = b.person_id
    left join lots l on l.id = b.lot_id
    left join sector_block_lifts x on x.block_id = b.id`;

const DUPLICATE_NAME = 'Ya hay un sector en servicio con ese nombre.';
const VIEW = ['sectors.manage', 'sectors.block'] as const;

/**
 * Sectores del barrio (gimnasio, sauna, playroom, SUM) con sus días, horario y quiénes entran.
 * Los arma la administración; soporte les pone los equipos. La administración y el jefe de
 * seguridad dejan a una persona o a una UF sin entrar a un sector, con motivo, y lo levantan.
 */
@Controller('communities/:communityId')
export class SectorsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  private async byId(tx: Tx, id: string) {
    return (await tx.query(`${SECTOR_SELECT} where s.id = $1`, [id])).rows[0];
  }

  private async requireSector(tx: Tx, id: string): Promise<{ name: string; retired_at: Date | null }> {
    const { rows } = await tx.query<{ name: string; retired_at: Date | null }>(
      'select name, retired_at from sectors where id = $1 for update',
      [id],
    );
    if (!rows[0]) throw new NotFoundException('El sector no existe en este barrio');
    return rows[0];
  }

  private detail(input: SectorInput) {
    return {
      name: input.name,
      audience: audienceText(input.audience),
      days: input.days.length === 7 ? 'todos' : input.days.map((d) => DAY_SHORT[d]).join(', '),
      opensAt: input.opensAt ?? 'todo el día',
      closesAt: input.closesAt ?? 'todo el día',
    };
  }

  @Get('sectors')
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, [...VIEW, 'devices.manage', 'devices.view'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${SECTOR_SELECT} order by s.retired_at nulls first, s.name`);
      return rows;
    });
  }

  @Post('sectors')
  async create(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'sectors.manage', communityId);
    const input = parseBody(sectorSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `insert into sectors (community_id, name, audience, days, opens_at, closes_at, created_by)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [communityId, input.name, input.audience, input.days, input.opensAt, input.closesAt, user.id],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'sector.create',
          entity: 'sector',
          entityId: rows[0].id,
          detail: this.detail(input),
        });
        return this.byId(tx, rows[0].id);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(DUPLICATE_NAME);
      throw err;
    }
  }

  @Post('sectors/:sectorId')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('sectorId', ParseUUIDPipe) sectorId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'sectors.manage', communityId);
    const input = parseBody(sectorSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        await this.requireSector(tx, sectorId);
        await tx.query(
          `update sectors set name = $2, audience = $3, days = $4, opens_at = $5, closes_at = $6 where id = $1`,
          [sectorId, input.name, input.audience, input.days, input.opensAt, input.closesAt],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'sector.update',
          entity: 'sector',
          entityId: sectorId,
          detail: { sectorId, ...this.detail(input) },
        });
        return this.byId(tx, sectorId);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(DUPLICATE_NAME);
      throw err;
    }
  }

  @Post('sectors/:sectorId/retire')
  async retire(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('sectorId', ParseUUIDPipe) sectorId: string,
  ) {
    return this.setRetired(user, communityId, sectorId, true);
  }

  @Post('sectors/:sectorId/reactivate')
  async reactivate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('sectorId', ParseUUIDPipe) sectorId: string,
  ) {
    return this.setRetired(user, communityId, sectorId, false);
  }

  private async setRetired(user: AuthUser, communityId: string, sectorId: string, retire: boolean) {
    await this.access.assert(user, 'sectors.manage', communityId);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const sector = await this.requireSector(tx, sectorId);
        if (retire === (sector.retired_at !== null)) {
          throw new ConflictException(retire ? 'El sector ya está dado de baja.' : 'El sector ya está en servicio.');
        }
        await tx.query(
          retire
            ? 'update sectors set retired_at = now(), retired_by = $2 where id = $1'
            : 'update sectors set retired_at = null, retired_by = null where id = $1',
          retire ? [sectorId, user.id] : [sectorId],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: retire ? 'sector.retire' : 'sector.reactivate',
          entity: 'sector',
          entityId: sectorId,
          detail: { sectorId, name: sector.name },
        });
        return this.byId(tx, sectorId);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(DUPLICATE_NAME);
      throw err;
    }
  }

  // ---- Bloqueos por sector ----

  @Get('sectors/:sectorId/blocks')
  async blocks(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('sectorId', ParseUUIDPipe) sectorId: string,
  ) {
    await this.access.assertAny(user, [...VIEW], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await this.requireSector(tx, sectorId);
      const { rows } = await tx.query(`${BLOCK_SELECT} where b.sector_id = $1 order by b.created_at desc, b.id limit 500`, [
        sectorId,
      ]);
      return rows;
    });
  }

  @Post('sectors/:sectorId/blocks')
  async block(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('sectorId', ParseUUIDPipe) sectorId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'sectors.block', communityId);
    const input = parseBody(blockSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const sector = await this.requireSector(tx, sectorId);
      let whom: { fullName?: string; code?: string };
      if (input.personId) {
        const { rows } = await tx.query<{ full_name: string }>('select full_name from persons where id = $1', [
          input.personId,
        ]);
        if (!rows[0]) throw new NotFoundException('La persona no existe en este barrio');
        whom = { fullName: rows[0].full_name };
      } else {
        const { rows } = await tx.query<{ code: string }>('select code from lots where id = $1', [input.lotId]);
        if (!rows[0]) throw new NotFoundException('La UF no existe en este barrio');
        whom = { code: rows[0].code };
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into sector_blocks (community_id, sector_id, person_id, lot_id, reason, valid_until, created_by, created_by_name)
         select $1, $2, $3, $4, $5, $6, u.id, u.full_name from users u where u.id = $7
         returning id`,
        [communityId, sectorId, input.personId, input.lotId, input.reason, input.validUntil, user.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'sector_block.create',
        entity: 'sector_block',
        entityId: rows[0].id,
        detail: { sectorId, name: sector.name, ...whom, reason: input.reason },
      });
      return (await tx.query(`${BLOCK_SELECT} where b.id = $1`, [rows[0].id])).rows[0];
    });
  }

  @Post('sector-blocks/:blockId/lift')
  async lift(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('blockId', ParseUUIDPipe) blockId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'sectors.block', communityId);
    const input = parseBody(liftSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const { rows } = await tx.query<{ sector_id: string }>('select sector_id from sector_blocks where id = $1', [
          blockId,
        ]);
        if (!rows[0]) throw new NotFoundException('Ese bloqueo no existe en este barrio');
        await tx.query(
          `insert into sector_block_lifts (community_id, block_id, reason, lifted_by, lifted_by_name)
           select $1, $2, $3, u.id, u.full_name from users u where u.id = $4`,
          [communityId, blockId, input.reason, user.id],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'sector_block.lift',
          entity: 'sector_block',
          entityId: blockId,
          detail: { sectorId: rows[0].sector_id, reason: input.reason },
        });
        return (await tx.query(`${BLOCK_SELECT} where b.id = $1`, [blockId])).rows[0];
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ese bloqueo ya está levantado.');
      throw err;
    }
  }

  /** Lo último que leyeron los equipos del sector, con lo que se decidió. */
  @Get('sectors/:sectorId/reads')
  async reads(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('sectorId', ParseUUIDPipe) sectorId: string,
  ) {
    await this.access.assertAny(user, [...VIEW], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await this.requireSector(tx, sectorId);
      const { rows } = await tx.query(
        `select r.id, r.value, r.decision, r.reason, r.full_name as "fullName", l.code as "lotCode",
                r.read_at as "readAt", r.simulated, d.name as "deviceName", d.direction
           from device_reads r
           join devices d on d.id = r.device_id
           left join lots l on l.id = r.lot_id
          where d.sector_id = $1
          order by r.read_at desc limit 100`,
        [sectorId],
      );
      return rows;
    });
  }
}
