import {
  BadRequestException,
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
import { optionalText } from '../common/fields';
import { parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE } from '../guard/guard-data';
import { isoDate } from '../registry/registry.controller';
import { toCsv } from '../reports/csv';
import { SlotAttendance, attendanceOf, attendanceText, hoursText, overlaps } from './attendance';

/** Francos y licencias: días en que una persona de la guardia no trabaja. */
export const LEAVE_KINDS = ['day_off', 'vacation', 'sick', 'other'] as const;
type LeaveKind = (typeof LEAVE_KINDS)[number];
/** Cómo se dice en una frase: «tiene franco ese día». */
const LEAVE_PHRASE: Record<LeaveKind, string> = {
  day_off: 'franco',
  vacation: 'vacaciones',
  sick: 'licencia por enfermedad',
  other: 'licencia',
};
/** Cómo se lee en la planilla. */
const LEAVE_LABEL: Record<LeaveKind, string> = {
  day_off: 'Franco',
  vacation: 'Vacaciones',
  sick: 'Enfermedad',
  other: 'Licencia',
};
const MAX_LEAVE_DAYS = 90;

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

const copySchema = z
  .object({
    from: isoDate,
    weeks: z.number({ message: 'Elegí cuántas semanas.' }).int().min(1, 'Al menos una semana.').max(8, 'Hasta 8 semanas.'),
  })
  .strict();

const leaveSchema = z
  .object({
    userId: z.string().uuid(),
    kind: z.enum(LEAVE_KINDS, { message: 'Elegí si es franco, vacaciones, enfermedad u otra licencia.' }),
    fromDate: isoDate,
    toDate: isoDate,
    note: optionalText(300),
  })
  .strict()
  .refine((v) => v.fromDate <= v.toDate, {
    message: 'La fecha de inicio tiene que ser anterior a la de fin.',
    path: ['toDate'],
  })
  .refine((v) => (Date.parse(v.toDate) - Date.parse(v.fromDate)) / 86_400_000 < MAX_LEAVE_DAYS, {
    message: `Una licencia puede ser de hasta ${MAX_LEAVE_DAYS} días.`,
    path: ['toDate'],
  });

const replaceSchema = z.object({ userId: z.string().uuid() }).strict();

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
  replacesName: string | null;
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
         ${local('d.ends_at', 'HH24:MI')} as until, ru.full_name as "replacesName"
    from duty_slots d join users u on u.id = d.user_id left join guard_posts gp on gp.id = d.guard_post_id
    left join duty_slots r on r.id = d.replaces_slot_id left join users ru on ru.id = r.user_id`;

const LEAVE_SELECT = `
  select l.id, l.user_id as "userId", u.full_name as "guardName", l.kind,
         to_char(l.from_date, 'YYYY-MM-DD') as "fromDate", to_char(l.to_date, 'YYYY-MM-DD') as "toDate",
         l.note, l.created_at as "createdAt", c.full_name as "createdByName"
    from duty_leaves l join users u on u.id = l.user_id join users c on c.id = l.created_by`;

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
    await this.requireGuard(input.userId, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await refuseIfOnLeave(tx, input.userId, input.date);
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

  /**
   * Copia los turnos de una semana (siete días desde `from`) a las semanas siguientes, con los
   * mismos días, horas y puestos. Lo que se pisaría con un turno ya cargado, de alguien que ya no
   * es de la guardia o en un puesto dado de baja se saltea y se devuelve con el motivo.
   */
  @Post('copy-week')
  @HttpCode(201)
  async copyWeek(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const { from, weeks } = parseBody(copySchema, body);
    const { rows: guardRows } = await this.db.query<{ id: string }>(
      `select distinct ra.user_id as id from role_assignments ra join users u on u.id = ra.user_id
        where ra.community_id = $1 and ra.role = any($2::text[]) and u.is_active`,
      [communityId, GUARD_ROLES],
    );
    const guards = new Set(guardRows.map((g) => g.id));
    return this.db.withCommunity(communityId, async (tx) => {
      const source = await tx.query<SlotRow & { retiredPost: boolean }>(
        `${SLOT_SELECT.replace('gp.name as "guardPostName",', 'gp.name as "guardPostName", gp.retired_at is not null as "retiredPost",')}
          where d.cancelled_at is null and ${inDays('d.starts_at')}
          order by d.starts_at, u.full_name, d.id`,
        [from, addDays(from, 6)],
      );
      let created = 0;
      const skipped: { guardName: string; date: string; from: string; until: string; reason: string }[] = [];
      for (let week = 1; week <= weeks; week++) {
        for (const slot of source.rows) {
          const date = addDays(slot.date, 7 * week);
          const skip = (reason: string) =>
            skipped.push({ guardName: slot.guardName, date, from: slot.from, until: slot.until, reason });
          if (!guards.has(slot.userId)) {
            skip('Ya no es de la guardia del barrio.');
            continue;
          }
          if (slot.retiredPost) {
            skip('El puesto está dado de baja.');
            continue;
          }
          const away = await leaveOn(tx, slot.userId, date);
          if (away) {
            skip(`Tiene ${LEAVE_PHRASE[away]} ese día.`);
            continue;
          }
          const inserted = await tx.query(
            `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by)
             values ($1, $2, $3,
                     (($4::timestamptz at time zone '${TIME_ZONE}') + make_interval(days => $6)) at time zone '${TIME_ZONE}',
                     (($5::timestamptz at time zone '${TIME_ZONE}') + make_interval(days => $6)) at time zone '${TIME_ZONE}',
                     $7)
             on conflict do nothing`,
            [communityId, slot.userId, slot.guardPostId, slot.startsAt, slot.endsAt, 7 * week, user.id],
          );
          if (inserted.rowCount === 1) created++;
          else skip('Ya tiene un turno en ese horario.');
        }
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'duty_slot.copy_week',
        entity: 'duty_slot',
        detail: { from, weeks, created, skipped: skipped.length },
      });
      return { created, skipped };
    });
  }

  /** Los francos y licencias que tocan esos días. */
  @Get('leaves')
  async leaves(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const { from, to } = parseBody(rangeSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${LEAVE_SELECT}
          where l.cancelled_at is null and l.from_date <= $2::date and l.to_date >= $1::date
          order by l.from_date, u.full_name, l.id`,
        [from, to],
      );
      return rows;
    });
  }

  /**
   * Un franco o una licencia por días. Puede caer sobre turnos ya cargados: esos dejan de contar como
   * falta y se cubren con un reemplazo.
   */
  @Post('leaves')
  @HttpCode(201)
  async createLeave(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const input = parseBody(leaveSchema, body);
    await this.requireGuard(input.userId, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      let leaveId: string;
      try {
        const { rows } = await tx.query<{ id: string }>(
          `insert into duty_leaves (community_id, user_id, kind, from_date, to_date, note, created_by)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [communityId, input.userId, input.kind, input.fromDate, input.toDate, input.note ?? null, user.id],
        );
        leaveId = rows[0].id;
      } catch (err) {
        if (pgErrorCode(err) === PG_EXCLUSION_VIOLATION) {
          throw new ConflictException('Esa persona ya tiene un franco o una licencia en esos días.');
        }
        throw err;
      }
      // El motivo puede decir algo de la salud de la persona: no va a la auditoría.
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'duty_leave.create',
        entity: 'duty_leave',
        entityId: leaveId,
        detail: { leaveId, userId: input.userId, kind: input.kind, fromDate: input.fromDate, toDate: input.toDate },
      });
      const { rows } = await tx.query(`${LEAVE_SELECT} where l.id = $1`, [leaveId]);
      return rows[0];
    });
  }

  @Post('leaves/:leaveId/cancel')
  @HttpCode(201)
  async cancelLeave(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('leaveId', ParseUUIDPipe) leaveId: string,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<{ cancelled: boolean }>(
        'select cancelled_at is not null as cancelled from duty_leaves where id = $1 for update',
        [leaveId],
      );
      if (!found.rows[0]) throw new NotFoundException('Ese franco o licencia no está cargado en este barrio.');
      if (found.rows[0].cancelled) throw new ConflictException('Ese franco o licencia ya estaba quitado.');
      await tx.query('update duty_leaves set cancelled_at = now(), cancelled_by = $2 where id = $1', [leaveId, user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'duty_leave.cancel',
        entity: 'duty_leave',
        entityId: leaveId,
        detail: { leaveId },
      });
      return { id: leaveId, cancelled: true };
    });
  }

  /**
   * Pasa un turno a otra persona de la guardia, para cubrir a quien falta: el original se quita del
   * cuadrante y el nuevo, con el mismo horario y puesto, dice a quién reemplaza. Si el nuevo no se
   * puede cargar, no se quita nada.
   */
  @Post(':slotId/replace')
  @HttpCode(201)
  async replace(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('slotId', ParseUUIDPipe) slotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'attendance.manage', communityId);
    const input = parseBody(replaceSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<{ userId: string; cancelled: boolean; date: string; from: string; until: string }>(
        `select user_id as "userId", cancelled_at is not null as cancelled,
                ${local('starts_at', 'YYYY-MM-DD')} as date, ${local('starts_at', 'HH24:MI')} as "from",
                ${local('ends_at', 'HH24:MI')} as until
           from duty_slots where id = $1 for update`,
        [slotId],
      );
      const slot = found.rows[0];
      if (!slot) throw new NotFoundException('Ese turno no está en el cuadrante de este barrio.');
      if (slot.cancelled) throw new ConflictException('Ese turno ya estaba quitado del cuadrante.');
      if (slot.userId === input.userId) throw new BadRequestException('Elegí a otra persona para el reemplazo.');
      await this.requireGuard(input.userId, communityId);
      await refuseIfOnLeave(tx, input.userId, slot.date);
      await tx.query('update duty_slots set cancelled_at = now(), cancelled_by = $2 where id = $1', [slotId, user.id]);
      const inserted = await overlapAsConflict(() =>
        tx.query<{ id: string }>(
          `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by, replaces_slot_id)
           select community_id, $2, guard_post_id, starts_at, ends_at, $3, id from duty_slots where id = $1
           returning id`,
          [slotId, input.userId, user.id],
        ),
      );
      const newId = inserted.rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'duty_slot.replace',
        entity: 'duty_slot',
        entityId: newId,
        detail: {
          slotId: newId,
          replacedSlotId: slotId,
          userId: input.userId,
          replacedUserId: slot.userId,
          date: slot.date,
          from: slot.from,
          until: slot.until,
        },
      });
      const [view] = await withAttendance(tx, await slotsWhere(tx, 'd.id = $1', [newId]));
      return view;
    });
  }

  private async requireGuard(userId: string, communityId: string) {
    const isGuard = await this.db.query(
      'select 1 from role_assignments where user_id = $1 and community_id = $2 and role = any($3::text[]) limit 1',
      [userId, communityId, GUARD_ROLES],
    );
    if (!isGuard.rows[0]) throw new ConflictException('Esa persona no es de la guardia de este barrio.');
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
      s.leave ? LEAVE_LABEL[s.leave.kind] : attendanceText(s),
    ]);
    return new StreamableFile(
      toCsv(['Día', 'Persona', 'Puesto', 'Desde', 'Hasta', 'Llegó', 'Se fue', 'Horas trabajadas', 'Estado'], rows),
      { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="presentismo_${from}_a_${to}.csv"` },
    );
  }
}

/** Un día AAAA-MM-DD más tantos días. */
function addDays(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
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

/** El franco o la licencia de esa persona ese día (AAAA-MM-DD), si tiene. */
async function leaveOn(tx: Tx, userId: string, date: string): Promise<LeaveKind | null> {
  const { rows } = await tx.query<{ kind: LeaveKind }>(
    `select kind from duty_leaves
      where user_id = $1 and cancelled_at is null and $2::date between from_date and to_date limit 1`,
    [userId, date],
  );
  return rows[0]?.kind ?? null;
}

async function refuseIfOnLeave(tx: Tx, userId: string, date: string) {
  const away = await leaveOn(tx, userId, date);
  if (away) throw new ConflictException(`Esa persona tiene ${LEAVE_PHRASE[away]} ese día.`);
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

type SlotView = SlotRow &
  SlotAttendance & {
    plannedMinutes: number;
    leave: { id: string; kind: LeaveKind } | null;
  };

/**
 * Cómo se cumplió cada turno. Si la persona tiene franco o licencia ese día y no vino, el turno no
 * cuenta como falta: figura con su licencia (`on_leave`).
 */
async function withAttendance(tx: Tx, slots: SlotRow[]): Promise<SlotView[]> {
  if (slots.length === 0) return [];
  const now = await dbNow(tx);
  const from = new Date(Math.min(...slots.map((s) => s.startsAt.getTime())));
  const to = new Date(Math.max(...slots.map((s) => s.endsAt.getTime())));
  const userIds = [...new Set(slots.map((s) => s.userId))];
  const shifts = await shiftsFor(tx, userIds, from, to);
  // Los demás turnos previstos de esas personas que esos turnos reales pueden pisar, aunque queden
  // fuera de lo pedido, para no contar dos veces las horas de un turno que cubre dos seguidos.
  const reach = shifts.reduce(
    (r, s) => ({
      from: Math.min(r.from, s.startedAt.getTime()),
      to: Math.max(r.to, (s.endedAt ?? now).getTime()),
    }),
    { from: from.getTime(), to: to.getTime() },
  );
  const { rows: planned } = await tx.query<{ id: string; userId: string; startsAt: Date; endsAt: Date }>(
    `select id, user_id as "userId", starts_at as "startsAt", ends_at as "endsAt" from duty_slots
      where user_id = any($1::uuid[]) and cancelled_at is null and starts_at < $3 and ends_at > $2`,
    [userIds, new Date(reach.from), new Date(reach.to)],
  );
  const days = slots.map((s) => s.date).sort();
  const { rows: leaves } = await tx.query<{ id: string; userId: string; kind: LeaveKind; fromDate: string; toDate: string }>(
    `select id, user_id as "userId", kind, to_char(from_date, 'YYYY-MM-DD') as "fromDate",
            to_char(to_date, 'YYYY-MM-DD') as "toDate"
       from duty_leaves
      where user_id = any($1::uuid[]) and cancelled_at is null and from_date <= $3::date and to_date >= $2::date`,
    [userIds, days[0], days[days.length - 1]],
  );
  return slots.map((slot) => {
    const attendance = attendanceOf(
      slot,
      shifts.filter((s) => s.userId === slot.userId),
      now,
      planned.filter((o) => o.userId === slot.userId && o.id !== slot.id),
    );
    const away = leaves.find((l) => l.userId === slot.userId && l.fromDate <= slot.date && slot.date <= l.toDate);
    return {
      ...slot,
      plannedMinutes: Math.round((slot.endsAt.getTime() - slot.startsAt.getTime()) / 60_000),
      ...attendance,
      status: away && attendance.status !== 'present' ? ('on_leave' as const) : attendance.status,
      leave: away ? { id: away.id, kind: away.kind } : null,
    };
  });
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
