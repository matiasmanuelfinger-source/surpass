import { Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentSession, CurrentUser } from '../auth/current-user';
import { revokeSessionIn } from '../auth/sessions';
import { Session } from '../auth/tokens';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { optionalText } from '../common/fields';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { findEntries, insertEntry } from '../logbook/logbook-data';
import { SHIFT_SELECT, Shift, findOpenShift, isEffective, isOpenStay, requireOpenShift } from './guard-data';

const openShiftSchema = z.object({ guardPostId: z.string().uuid() });
const closeShiftSchema = z.object({ handoverNote: optionalText(2000) }).strict();

/**
 * Traspaso del turno: lo que dejó escrito el turno anterior del mismo puesto. Una vez que el
 * guardia dejó constancia de haberlo leído, queda atado a ese turno aunque después empiece otro.
 */
async function handoverOf(tx: Tx, shiftId: string) {
  const mine = await tx.query<{ guard_post_id: string; started_at: Date; from_id: string | null; read_at: Date | null }>(
    `select guard_post_id, started_at, handover_from_shift_id as from_id, handover_read_at as read_at
       from shifts where id = $1 for update`,
    [shiftId],
  );
  const shift = mine.rows[0];
  let fromId = shift.from_id;
  if (!fromId) {
    const previous = await tx.query<{ id: string }>(
      `select id from shifts where guard_post_id = $1 and id <> $2 and started_at <= $3
        order by started_at desc, id limit 1`,
      [shift.guard_post_id, shiftId, shift.started_at],
    );
    fromId = previous.rows[0]?.id ?? null;
  }
  if (!fromId) return { from: null, entries: [], readAt: null };
  const from = await tx.query(
    `select s.id as "shiftId", u.full_name as "guardName", gp.name as "guardPostName",
            s.started_at as "startedAt", s.ended_at as "endedAt"
       from shifts s join users u on u.id = s.user_id join guard_posts gp on gp.id = s.guard_post_id
      where s.id = $1`,
    [fromId],
  );
  const entries = await findEntries(tx, 'e.shift_id = $1', [fromId], 'order by e.created_at, e.id');
  return { from: from.rows[0] as { shiftId: string }, entries, readAt: shift.read_at };
}

/**
 * Toman turno quien registra en el puesto y el rondín, que no registra pero tiene que figurar en
 * el presentismo.
 */
const SHIFT_TAKERS: Action[] = ['movements.register', 'patrols.walk'];

/** Turnos: un guardia toma un puesto para poder registrar y lo cierra al irse. */
@Controller('communities/:communityId/shifts')
export class ShiftsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('current')
  async current(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, SHIFT_TAKERS, communityId);
    return this.db.withCommunity(communityId, async (tx) => ({ shift: await findOpenShift(tx, user.id) }));
  }

  @Post()
  async open(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ): Promise<Shift> {
    await this.access.assertAny(user, SHIFT_TAKERS, communityId);
    const input = parseBody(openShiftSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        // Se toma con candado compartido: no se puede dar de baja el puesto mientras se abre el turno.
        const post = await tx.query<{ active: boolean }>(
          'select retired_at is null as active from guard_posts where id = $1 for share',
          [input.guardPostId],
        );
        if (!post.rows[0]) throw new NotFoundException('El puesto no existe en este barrio');
        if (!post.rows[0].active) throw new ConflictException('Ese puesto está dado de baja.');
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

  /** Lo que dejó el turno anterior del puesto, para quien lo acaba de tomar. */
  @Get('current/handover')
  async handover(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => handoverOf(tx, (await requireOpenShift(tx, user.id)).id));
  }

  /** Constancia de que el guardia leyó lo que dejó el turno anterior. Se deja una sola vez. */
  @Post('current/handover/read')
  @HttpCode(200)
  async readHandover(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const handover = await handoverOf(tx, shift.id);
      if (!handover.from) throw new ConflictException('Este puesto no tiene un turno anterior.');
      if (handover.readAt) return handover;
      const { rows } = await tx.query<{ read_at: Date }>(
        'update shifts set handover_from_shift_id = $2, handover_read_at = now() where id = $1 returning handover_read_at as read_at',
        [shift.id, handover.from.shiftId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'shift.handover_read',
        entity: 'shift',
        entityId: shift.id,
        detail: { fromShiftId: handover.from.shiftId, entries: handover.entries.length },
      });
      return { ...handover, readAt: rows[0].read_at };
    });
  }

  /**
   * Cierra el turno y devuelve el resumen de lo registrado en él. La nota para el turno que
   * sigue, si la hay, queda en el libro de novedades. La sesión con la que se cerró se cierra
   * también: el que llega al puesto ingresa con su cuenta y no hereda la del que se va.
   */
  @Post('current/close')
  @HttpCode(200)
  async close(
    @CurrentUser() user: AuthUser,
    @CurrentSession() session: Session,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    const allowed = await this.access.assertAny(user, SHIFT_TAKERS, communityId);
    const input = parseBody(closeShiftSchema, body ?? {});
    // La nota de traspaso va al libro del puesto: la deja solo quien registra en él.
    if (input.handoverNote && !allowed.has('movements.register')) {
      throw new ForbiddenException('No tenés permiso para dejar una nota en el libro del puesto.');
    }
    return this.db.withCommunity(communityId, async (tx) => {
      const closed = await tx.query<{ id: string; guard_post_id: string }>(
        'update shifts set ended_at = now() where user_id = $1 and ended_at is null returning id, guard_post_id',
        [user.id],
      );
      if (!closed.rows[0]) throw new ConflictException('No tenés un turno abierto.');
      const shiftId = closed.rows[0].id;
      if (input.handoverNote) {
        await insertEntry(tx, {
          communityId,
          shiftId,
          guardPostId: closed.rows[0].guard_post_id,
          authorUserId: user.id,
          authorName: user.fullName,
          kind: 'handover',
          body: input.handoverNote,
        });
      }
      const shift = await tx.query<Shift>(`${SHIFT_SELECT} where s.id = $1`, [shiftId]);
      const summary = await tx.query<{ entries: number; exits: number; rejections: number; inside: number; logbookEntries: number }>(
        `select
           (select count(*)::int from movements m where m.shift_id = $1 and m.direction = 'entry' and ${isEffective('m')}) as entries,
           (select count(*)::int from movements m where m.shift_id = $1 and m.direction = 'exit' and ${isEffective('m')}) as exits,
           (select count(*)::int from consultations q where q.shift_id = $1 and q.outcome = 'rejected') as rejections,
           (select count(*)::int from movements m where ${isOpenStay('m')}) as inside,
           (select count(*)::int from logbook_entries e where e.shift_id = $1) as "logbookEntries"`,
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
      await revokeSessionIn(tx, session);
      return { ...shift.rows[0], summary: summary.rows[0] };
    });
  }
}
