import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database } from '../db/database';
import { SHIFT_SELECT, Shift, findOpenShift, isEffective, isOpenStay } from './guard-data';

const openShiftSchema = z.object({ guardPostId: z.string().uuid() });

/** Turnos: un guardia toma un puesto para poder registrar y lo cierra al irse. */
@Controller('communities/:communityId/shifts')
export class ShiftsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('current')
  async current(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => ({ shift: await findOpenShift(tx, user.id) }));
  }

  @Post()
  async open(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ): Promise<Shift> {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(openShiftSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const post = await tx.query('select 1 from guard_posts where id = $1', [input.guardPostId]);
        if (!post.rows[0]) throw new NotFoundException('El puesto no existe en este barrio');
        const { rows } = await tx.query<{ id: string }>(
          'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id',
          [communityId, input.guardPostId, user.id],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'shift.open',
          entity: 'shift',
          entityId: rows[0].id,
          detail: { guardPostId: input.guardPostId },
        });
        return (await findOpenShift(tx, user.id)) as Shift;
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
        throw new ConflictException('Ya tenés un turno abierto. Cerralo antes de tomar otro puesto.');
      }
      throw err;
    }
  }

  /** Cierra el turno y devuelve el resumen de lo registrado en él. */
  @Post('current/close')
  @HttpCode(200)
  async close(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const closed = await tx.query<{ id: string }>(
        'update shifts set ended_at = now() where user_id = $1 and ended_at is null returning id',
        [user.id],
      );
      if (!closed.rows[0]) throw new ConflictException('No tenés un turno abierto.');
      const shiftId = closed.rows[0].id;
      const shift = await tx.query<Shift>(`${SHIFT_SELECT} where s.id = $1`, [shiftId]);
      const summary = await tx.query<{ entries: number; exits: number; rejections: number; inside: number }>(
        `select
           (select count(*)::int from movements m where m.shift_id = $1 and m.direction = 'entry' and ${isEffective('m')}) as entries,
           (select count(*)::int from movements m where m.shift_id = $1 and m.direction = 'exit' and ${isEffective('m')}) as exits,
           (select count(*)::int from consultations q where q.shift_id = $1 and q.outcome = 'rejected') as rejections,
           (select count(*)::int from movements m where ${isOpenStay('m')}) as inside`,
        [shiftId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'shift.close',
        entity: 'shift',
        entityId: shiftId,
        detail: summary.rows[0],
      });
      return { ...shift.rows[0], summary: summary.rows[0] };
    });
  }
}
