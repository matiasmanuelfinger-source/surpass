import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Role } from '../authz/permissions';
import { parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE } from '../guard/guard-data';
import { isoDate } from '../registry/registry.controller';
import { toCsv } from '../reports/csv';
import { SlotAttendance, attendanceOf, attendanceText, hoursText, overlaps } from './attendance';

/** Los roles de la guardia: a ellos se los carga en el cuadrante. */
export const GUARD_ROLES: readonly Role[] = ['security_chief', 'shift_supervisor', 'guard', 'patrol_guard'];
const PG_EXCLUSION_VIOLATION = '23P01';
const MAX_DAYS = 31;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');

const createSchema = z
  .object({
    userId: z.string().uuid(),
    guardPostId: z.string().uuid().nullable(),
    date: isoDate,
    from: hhmm,
    until: hhmm,
  })
  .strict()
  .refine((v) => v.from !== v.until, { message: 'Desde y hasta no pueden ser la misma hora.', path: ['until'] });

const rangeSchema = z
  .object({ from: isoDate, to: isoDate })
  .strict()
  .refine((v) => v.from <= v.to, { message: 'La fecha de inicio tiene que ser anterior a la de fin.', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 < MAX_DAYS, {
    message: `Elegí hasta ${MAX_DAYS} días.`,
    path: ['to'],
  });

interface SlotRow {
  id: string;
  userId: string;
  guardName: string;
  guardPostId: string | null;
  guardPostName: string | null;
  startsAt: Date;
  endsAt: Date;
  date: string;
  from: string;
  until: string;
}

interface ShiftRow {
  shiftId: string;
  userId: string;
  guardName: string;
  guardPostName: string;
  startedAt: Date;
  endedAt: Date | null;
}

const local = (column: string, format: string) => `to_char(${column} at time zone '${TIME_ZONE}', '${format}')`;

const SLOT_SELECT = `
  select d.id, d.user_id as "userId", u.full_name as "guardName", d.guard_post_id as "guardPostId",
         gp.name as "guardPostName", d.starts_at as "startsAt", d.ends_at as "endsAt",
         ${local('d.starts_at', 'YYYY-MM-DD')} as date, ${local('d.starts_at', 'HH24:MI')} as "from",
         ${local('d.ends_at', 'HH24:MI')} as until
    from duty_slots d join users u on u.id = d.user_id left join guard_posts gp on gp.id = d.guard_post_id`;

/** La columna cae entre el comienzo del día $1 y el final del día $2, en hora de Argentina. */
const inDays = (column: string) =>
  `${column} >= ($1::date::timestamp at time zone '${TIME_ZONE}') and ${column} < (($2::date + 1)::timestamp at time zone '${TIME_ZONE}')`;

/**
 * Presentismo: el cuadrante de la guardia (`duty_slots`) y cómo se cumplió, comparado con los
 * turnos que la guardia abrió y cerró de verdad. Lo arman el jefe de seguridad y la
 * administración (`attendance.manage`).
 */
@Controller('communities/:communityId/duty-slots')
export class DutySlotsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** La gente de la guardia del barrio, para elegir a quién cargar. */
  @Get('guards')
  async guards(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const { rows } = await this.db.query<{ id: string; fullName: string; role: Role }>(
      `select distinct on (u.id) u.id, u.full_name as "fullName", ra.role
         from role_assignments ra join users u on u.id = ra.user_id
        where ra.community_id = $1 and ra.role = any($2::text[]) and u.is_active
        order by u.id, array_position($2::text[], ra.role::text)`,
      [communityId, GUARD_ROLES],
    );
    return rows.sort((a, b) => a.fullName.localeCompare(b.fullName, 'es'));
  }

  /** Los puestos en servicio, para elegir dónde va cada turno. */
  @Get('posts')
  async posts(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'attendance.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `select p.id, p.name, g.name as "gateName" from guard_posts p join gates g on g.id = p.gate_id
          where p.retired_at is null order by g.name, p.name`,
      );
      return rows;
    });
  }

  @Post()
  @HttpCode(201)
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const input = parseBody(createSchema, body);
    const isGuard = await this.db.query(
      'select 1 from role_assignments where user_id = $1 and community_id = $2 and role = any($3::text[]) limit 1',
      [input.userId, communityId, GUARD_ROLES],
    );
    if (!isGuard.rows[0]) throw new ConflictException('Esa persona no es de la guardia de este barrio.');
    return this.db.withCommunity(communityId, async (tx) => {
      if (input.guardPostId) {
        const post = await tx.query<{ active: boolean }>(
          'select retired_at is null as active from guard_posts where id = $1',
          [input.guardPostId],
        );
        if (!post.rows[0]) throw new NotFoundException('El puesto no existe en este barrio');
        if (!post.rows[0].active) throw new ConflictException('Ese puesto está dado de baja.');
      }
      // Si la hora de salida es menor o igual que la de entrada, el turno termina al día siguiente.
      const inserted = await overlapAsConflict(() =>
        tx.query<{ id: string }>(
          `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by)
           values ($1, $2, $3,
                   ($4::date + $5::time) at time zone '${TIME_ZONE}',
                   ($4::date + case when $6::time <= $5::time then 1 else 0 end + $6::time) at time zone '${TIME_ZONE}',
                   $7)
           returning id`,
          [communityId, input.userId, input.guardPostId, input.date, input.from, input.until, user.id],
        ),
      );
      const slotId = inserted.rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'duty_slot.create',
        entity: 'duty_slot',
        entityId: slotId,
        detail: {
          slotId,
          userId: input.userId,
          guardPostId: input.guardPostId,
          date: input.date,
          from: input.from,
          until: input.until,
        },
      });
      const [view] = await withAttendance(tx, await slotsWhere(tx, 'd.id = $1', [slotId]));
      return view;
    });
  }

  @Post(':slotId/cancel')
  @HttpCode(201)
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('slotId', ParseUUIDPipe) slotId: string,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<{ cancelled: boolean }>(
        'select cancelled_at is not null as cancelled from duty_slots where id = $1 for update',
        [slotId],
      );
      if (!found.rows[0]) throw new NotFoundException('Ese turno no está en el cuadrante de este barrio.');
      if (found.rows[0].cancelled) throw new ConflictException('Ese turno ya estaba quitado del cuadrante.');
      await tx.query('update duty_slots set cancelled_at = now(), cancelled_by = $2 where id = $1', [slotId, user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'duty_slot.cancel',
        entity: 'duty_slot',
        entityId: slotId,
        detail: { slotId },
      });
      return { id: slotId, cancelled: true };
    });
  }

  /** El cuadrante de unos días con cómo se cumplió cada turno, y los turnos que nadie planeó. */
  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const { from, to } = parseBody(rangeSchema, query);
    return this.db.withCommunity(communityId, async (tx) => attendanceReport(tx, from, to));
  }

  /** La planilla para liquidar las horas. Tiene datos de personas: cada descarga se audita. */
  @Get('sheet')
  @Header('Cache-Control', 'private, no-store')
  async sheet(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'attendance.manage', communityId);
    const { from, to } = parseBody(rangeSchema, query);
    const report = await this.db.withCommunity(communityId, async (tx) => {
      const found = await attendanceReport(tx, from, to);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'attendance.download',
        entity: 'report',
        detail: { report: 'attendance', from, to, rows: found.slots.length },
      });
      return found;
    });
    const day = (date: string) => date.split('-').reverse().join('/');
    const rows = report.slots.map((s) => [
      day(s.date),
      s.guardName,
      s.guardPostName ?? 'Sin puesto',
      s.from,
      s.until,
      s.arrivedAt ? clock(s.arrivedAt) : '',
      s.leftAt ? clock(s.leftAt) : '',
      hoursText(s.workedMinutes),
      attendanceText(s),
    ]);
    return new StreamableFile(
      toCsv(['Día', 'Persona', 'Puesto', 'Desde', 'Hasta', 'Llegó', 'Se fue', 'Horas trabajadas', 'Estado'], rows),
      { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="presentismo_${from}_a_${to}.csv"` },
    );
  }
}

const clockFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const clock = (at: Date) => clockFormat.format(at);

async function overlapAsConflict<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (pgErrorCode(err) === PG_EXCLUSION_VIOLATION)
      throw new ConflictException('Esa persona ya tiene un turno en ese horario.');
    throw err;
  }
}

async function slotsWhere(tx: Tx, condition: string, params: unknown[]): Promise<SlotRow[]> {
  const { rows } = await tx.query<SlotRow>(
    `${SLOT_SELECT} where ${condition} order by d.starts_at, u.full_name, d.id`,
    params,
  );
  return rows;
}

/** Los turnos reales de esas personas que pueden pisar esos turnos previstos. */
async function shiftsFor(tx: Tx, userIds: string[], from: Date, to: Date): Promise<ShiftRow[]> {
  const { rows } = await tx.query<ShiftRow>(
    `select s.id as "shiftId", s.user_id as "userId", u.full_name as "guardName", gp.name as "guardPostName",
            s.started_at as "startedAt", s.ended_at as "endedAt"
       from shifts s join users u on u.id = s.user_id join guard_posts gp on gp.id = s.guard_post_id
      where s.user_id = any($1::uuid[]) and s.started_at < $3 and coalesce(s.ended_at, now()) > $2
      order by s.started_at, s.id`,
    [userIds, from, to],
  );
  return rows;
}

async function withAttendance(
  tx: Tx,
  slots: SlotRow[],
): Promise<(SlotRow & SlotAttendance & { plannedMinutes: number })[]> {
  if (slots.length === 0) return [];
  const now = await dbNow(tx);
  const from = new Date(Math.min(...slots.map((s) => s.startsAt.getTime())));
  const to = new Date(Math.max(...slots.map((s) => s.endsAt.getTime())));
  const shifts = await shiftsFor(tx, [...new Set(slots.map((s) => s.userId))], from, to);
  return slots.map((slot) => ({
    ...slot,
    plannedMinutes: Math.round((slot.endsAt.getTime() - slot.startsAt.getTime()) / 60_000),
    ...attendanceOf(
      slot,
      shifts.filter((s) => s.userId === slot.userId),
      now,
    ),
  }));
}

async function dbNow(tx: Tx): Promise<Date> {
  const { rows } = await tx.query<{ now: Date }>('select now() as now');
  return rows[0].now;
}

async function attendanceReport(tx: Tx, from: string, to: string) {
  const slots = await withAttendance(
    tx,
    await slotsWhere(tx, `d.cancelled_at is null and ${inDays('d.starts_at')}`, [from, to]),
  );
  const now = await dbNow(tx);
  // Turnos que empezaron en el período y no pisan ningún turno previsto de esa persona.
  const { rows: started } = await tx.query<ShiftRow>(
    `select s.id as "shiftId", s.user_id as "userId", u.full_name as "guardName", gp.name as "guardPostName",
            s.started_at as "startedAt", s.ended_at as "endedAt"
       from shifts s join users u on u.id = s.user_id join guard_posts gp on gp.id = s.guard_post_id
      where ${inDays('s.started_at')}
      order by s.started_at, s.id`,
    [from, to],
  );
  const planned = await tx.query<{ userId: string; startsAt: Date; endsAt: Date }>(
    `select user_id as "userId", starts_at as "startsAt", ends_at as "endsAt" from duty_slots
      where cancelled_at is null and user_id = any($1::uuid[])`,
    [[...new Set(started.map((s) => s.userId))]],
  );
  const unplanned = started
    .filter((shift) => !planned.rows.some((slot) => slot.userId === shift.userId && overlaps(slot, shift, now)))
    .map((s) => ({
      ...s,
      onDuty: s.endedAt === null,
      workedMinutes: Math.round(((s.endedAt ?? now).getTime() - s.startedAt.getTime()) / 60_000),
    }));
  return { slots, unplanned };
}
