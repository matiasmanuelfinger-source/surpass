import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { localToday } from '../authorizations/validity';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { blankAsNull, documentNumber, plate } from '../common/fields';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { isoDate } from '../registry/registry.controller';
import { blockIsActive } from './block-list';

const reason = z.string().trim().min(1, 'Escribí el motivo').max(300);

const createSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120),
    documentNumber: blankAsNull(documentNumber),
    plate: blankAsNull(plate),
    personId: z.string().uuid().nullish().transform((v) => v ?? null),
    reason,
    validUntil: isoDate.nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.documentNumber !== null || v.plate !== null || v.personId !== null, {
    path: ['documentNumber'],
    message: 'Indicá el documento, la patente o la persona del padrón: con el nombre solo no se puede frenar a nadie',
  })
  .refine((v) => v.validUntil === null || v.validUntil >= localToday(), {
    path: ['validUntil'],
    message: 'La fecha de fin no puede ser anterior a hoy',
  });

const liftSchema = z.object({ reason });

const BLOCK_SELECT = `
  select b.id, b.person_id as "personId", b.full_name as "fullName", b.document_number as "documentNumber", b.plate,
         b.reason, to_char(b.valid_until, 'YYYY-MM-DD') as "validUntil", b.created_by_name as "createdByName",
         b.created_at as "createdAt",
         case when x.id is not null then 'lifted' when ${blockIsActive('b')} then 'active' else 'expired' end as state,
         x.lifted_by_name as "liftedByName", x.reason as "liftReason", x.created_at as "liftedAt"
    from block_list_entries b
    left join block_list_lifts x on x.entry_id = b.id`;

/**
 * Lista de bloqueo del barrio: quién no puede entrar y por qué. La cargan la administración y el
 * jefe de seguridad; el puesto la ve en la búsqueda y la API frena el ingreso.
 */
@Controller('communities/:communityId/blocks')
export class BlockListController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'blocklist.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${BLOCK_SELECT} order by b.created_at desc, b.id limit 500`);
      return rows;
    });
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'blocklist.manage', communityId);
    const input = parseBody(createSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      if (input.personId) {
        const person = await tx.query('select 1 from persons where id = $1', [input.personId]);
        if (!person.rows[0]) throw new NotFoundException('La persona no existe en este barrio');
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into block_list_entries
           (community_id, person_id, full_name, document_number, plate, reason, valid_until, created_by, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, (select full_name from users where id = $8)) returning id`,
        [communityId, input.personId, input.fullName, input.documentNumber, input.plate, input.reason, input.validUntil, user.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'block.create',
        entity: 'block',
        entityId: rows[0].id,
        detail: { blockId: rows[0].id, fullName: input.fullName },
      });
      return this.byId(tx, rows[0].id);
    });
  }

  @Post(':blockId/lift')
  async lift(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('blockId', ParseUUIDPipe) blockId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'blocklist.manage', communityId);
    const input = parseBody(liftSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const found = await tx.query('select 1 from block_list_entries where id = $1', [blockId]);
        if (!found.rows[0]) throw new NotFoundException('Ese bloqueo no existe en este barrio');
        await tx.query(
          `insert into block_list_lifts (community_id, entry_id, lifted_by, lifted_by_name, reason)
           values ($1, $2, $3, (select full_name from users where id = $3), $4)`,
          [communityId, blockId, user.id, input.reason],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'block.lift',
          entity: 'block',
          entityId: blockId,
          detail: { blockId },
        });
        return this.byId(tx, blockId);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ese bloqueo ya fue levantado.');
      throw err;
    }
  }

  private async byId(tx: Tx, id: string) {
    const { rows } = await tx.query(`${BLOCK_SELECT} where b.id = $1`, [id]);
    return rows[0];
  }
}
