import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import { CheckpointCodes } from './checkpoint-codes';
import { DayPatrol, slotsOfDay } from './patrol-schedule';

/** Texto que tiene que venir escrito, con el mensaje que ve la persona si falta. */
const required = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max)
    .default('')
    .refine((v) => v !== '', message);

const checkpointSchema = z
  .object({ name: required(80, 'Escribí el nombre del punto.'), hint: optionalText(200) })
  .strict();

const routeSchema = z
  .object({
    name: required(80, 'Escribí el nombre del recorrido.'),
    maxMinutes: z.number().int().min(5).max(480),
    checkpointIds: z
      .array(z.string().uuid())
      .min(1, 'Elegí al menos un punto.')
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, 'Un punto figura dos veces.'),
    weekdays: z.array(z.number().int().min(1).max(7)).max(7).default([1, 2, 3, 4, 5, 6, 7]),
    times: z
      .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Escribí cada horario en 24 h, como 22:00.'))
      .max(24, 'Hasta 24 horarios por día.')
      .default([])
      .refine((times) => new Set(times).size === times.length, 'Un horario figura dos veces.'),
  })
  .strict()
  .refine((v) => v.times.length === 0 || v.weekdays.length > 0, { path: ['weekdays'], message: 'Elegí al menos un día.' })
  .transform((v) => ({ ...v, weekdays: [...new Set(v.weekdays)].sort(), times: [...v.times].sort() }));

interface CheckpointRow {
  id: string;
  name: string;
  hint: string | null;
  codeVersion: number;
  retiredAt: string | null;
}

interface RouteRow {
  id: string;
  name: string;
  maxMinutes: number;
  checkpointIds: string[];
  weekdays: number[];
  times: string[];
  retiredAt: string | null;
}

const CHECKPOINT_SELECT = `select id, name, hint, code_version as "codeVersion", retired_at as "retiredAt" from checkpoints`;
const ROUTE_SELECT = `select id, name, max_minutes as "maxMinutes", checkpoint_ids as "checkpointIds",
         weekdays::int[] as weekdays,
         array(select to_char(t, 'HH24:MI') from unnest(times) t order by t) as times,
         retired_at as "retiredAt"
  from patrol_routes`;

/**
 * Puntos de control y recorridos de las rondas. Los arman la administración y el jefe de
 * seguridad (`patrols.manage`); la guardia ve los recorridos en servicio para empezar una ronda,
 * pero nunca los códigos de los puntos.
 */
@Controller('communities/:communityId')
export class PatrolSetupController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly codes: CheckpointCodes,
  ) {}

  @Get('checkpoints')
  async listCheckpoints(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'patrols.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<CheckpointRow>(
        `${CHECKPOINT_SELECT} order by retired_at is not null, lower(name), id`,
      );
      return rows.map((p) => this.withCode(p));
    });
  }

  @Post('checkpoints')
  @HttpCode(201)
  async createCheckpoint(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    const input = parseBody(checkpointSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await uniqueName(() =>
        tx.query<{ id: string }>(
          'insert into checkpoints (community_id, name, hint) values ($1, $2, $3) returning id',
          [communityId, input.name, input.hint],
        ),
      );
      await audit(tx, user, communityId, 'checkpoint.create', 'checkpoint', rows[0].id, { checkpointId: rows[0].id });
      return this.withCode(await checkpointById(tx, rows[0].id));
    });
  }

  @Post('checkpoints/:checkpointId')
  @HttpCode(201)
  async updateCheckpoint(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('checkpointId', ParseUUIDPipe) checkpointId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    const input = parseBody(checkpointSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireCheckpoint(tx, checkpointId);
      await uniqueName(() =>
        tx.query('update checkpoints set name = $2, hint = $3 where id = $1', [checkpointId, input.name, input.hint]),
      );
      await audit(tx, user, communityId, 'checkpoint.update', 'checkpoint', checkpointId, { checkpointId });
      return this.withCode(await checkpointById(tx, checkpointId));
    });
  }

  /** Pasa el punto a la versión siguiente: el código impreso deja de valer y hay que reimprimirlo. */
  @Post('checkpoints/:checkpointId/new-code')
  @HttpCode(201)
  async newCode(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('checkpointId', ParseUUIDPipe) checkpointId: string,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireCheckpoint(tx, checkpointId);
      await tx.query('update checkpoints set code_version = code_version + 1 where id = $1', [checkpointId]);
      await audit(tx, user, communityId, 'checkpoint.new_code', 'checkpoint', checkpointId, { checkpointId });
      return this.withCode(await checkpointById(tx, checkpointId));
    });
  }

  @Post('checkpoints/:checkpointId/retire')
  @HttpCode(201)
  async retireCheckpoint(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('checkpointId', ParseUUIDPipe) checkpointId: string,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await requireCheckpoint(tx, checkpointId);
      if (found.retiredAt) throw new ConflictException('Ese punto ya estaba dado de baja.');
      const usedBy = await tx.query<{ name: string }>(
        'select name from patrol_routes where retired_at is null and $1 = any(checkpoint_ids) order by lower(name) limit 1',
        [checkpointId],
      );
      if (usedBy.rows[0]) {
        throw new ConflictException(
          `Ese punto está en el recorrido ${usedBy.rows[0].name}: sacalo antes de darlo de baja.`,
        );
      }
      await tx.query('update checkpoints set retired_at = now() where id = $1', [checkpointId]);
      await audit(tx, user, communityId, 'checkpoint.retire', 'checkpoint', checkpointId, { checkpointId });
      return this.withCode(await checkpointById(tx, checkpointId));
    });
  }

  @Post('checkpoints/:checkpointId/reactivate')
  @HttpCode(201)
  async reactivateCheckpoint(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('checkpointId', ParseUUIDPipe) checkpointId: string,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await requireCheckpoint(tx, checkpointId);
      if (!found.retiredAt) throw new ConflictException('Ese punto ya está en servicio.');
      await uniqueName(() => tx.query('update checkpoints set retired_at = null where id = $1', [checkpointId]));
      await audit(tx, user, communityId, 'checkpoint.reactivate', 'checkpoint', checkpointId, { checkpointId });
      return this.withCode(await checkpointById(tx, checkpointId));
    });
  }

  /** La administración ve todos; la guardia, los que están en servicio, para elegir cuál recorrer. */
  @Get('patrol-routes')
  async listRoutes(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    const granted = await this.access.assertAny(user, ['patrols.manage', 'patrols.walk'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<RouteRow>(
        granted.has('patrols.manage')
          ? `${ROUTE_SELECT} order by retired_at is not null, lower(name), id`
          : `${ROUTE_SELECT} where retired_at is null order by lower(name), id`,
      );
      return withCheckpoints(tx, rows);
    });
  }

  /**
   * Las rondas programadas de hoy y cómo van. Las ven quienes arman y supervisan las rondas, y
   * quienes las hacen, para saber cuál les toca.
   */
  @Get('patrol-schedule')
  async todaySchedule(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, ['patrols.manage', 'patrols.view_all', 'patrols.walk'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows: today } = await tx.query<{ date: string; weekday: number; now: Date }>(
        `select to_char(${TODAY}, 'YYYY-MM-DD') as date, extract(isodow from ${TODAY})::int as weekday, now() as now`,
      );
      const { rows: routes } = await tx.query<RouteRow>(
        `${ROUTE_SELECT} where retired_at is null and cardinality(times) > 0`,
      );
      // Desde las 23:45 de ayer: una ronda puede adelantarse 15 minutos al primer horario del día.
      const { rows: patrols } = await tx.query<DayPatrol>(
        `select p.id, p.route_id as "routeId", p.guard_name as "guardName", p.started_at as "startedAt",
                e.ended_at as "endedAt"
           from patrols p left join patrol_ends e on e.patrol_id = p.id
          where p.started_at >= ($1::date::timestamp - interval '15 minutes') at time zone '${TIME_ZONE}'`,
        [today[0].date],
      );
      return { date: today[0].date, slots: slotsOfDay(routes, patrols, today[0], today[0].now) };
    });
  }

  @Post('patrol-routes')
  @HttpCode(201)
  async createRoute(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    const input = parseBody(routeSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireUsableCheckpoints(tx, input.checkpointIds);
      const { rows } = await tx.query<{ id: string }>(
        `insert into patrol_routes (community_id, name, checkpoint_ids, max_minutes, weekdays, times)
         values ($1, $2, $3, $4, $5, $6::time[]) returning id`,
        [communityId, input.name, input.checkpointIds, input.maxMinutes, input.weekdays, input.times],
      );
      await audit(tx, user, communityId, 'patrol_route.create', 'patrol_route', rows[0].id, { routeId: rows[0].id });
      return routeView(tx, rows[0].id);
    });
  }

  @Post('patrol-routes/:routeId')
  @HttpCode(201)
  async updateRoute(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('routeId', ParseUUIDPipe) routeId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    const input = parseBody(routeSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireRoute(tx, routeId);
      await requireUsableCheckpoints(tx, input.checkpointIds);
      await tx.query(
        `update patrol_routes set name = $2, checkpoint_ids = $3, max_minutes = $4, weekdays = $5, times = $6::time[]
          where id = $1`,
        [routeId, input.name, input.checkpointIds, input.maxMinutes, input.weekdays, input.times],
      );
      await audit(tx, user, communityId, 'patrol_route.update', 'patrol_route', routeId, { routeId });
      return routeView(tx, routeId);
    });
  }

  @Post('patrol-routes/:routeId/retire')
  @HttpCode(201)
  async retireRoute(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('routeId', ParseUUIDPipe) routeId: string,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await requireRoute(tx, routeId);
      if (found.retiredAt) throw new ConflictException('Ese recorrido ya estaba dado de baja.');
      await tx.query('update patrol_routes set retired_at = now() where id = $1', [routeId]);
      await audit(tx, user, communityId, 'patrol_route.retire', 'patrol_route', routeId, { routeId });
      return routeView(tx, routeId);
    });
  }

  @Post('patrol-routes/:routeId/reactivate')
  @HttpCode(201)
  async reactivateRoute(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('routeId', ParseUUIDPipe) routeId: string,
  ) {
    await this.access.assert(user, 'patrols.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await requireRoute(tx, routeId);
      if (!found.retiredAt) throw new ConflictException('Ese recorrido ya está en servicio.');
      // Sus puntos pueden haberse dado de baja mientras tanto.
      await requireUsableCheckpoints(tx, found.checkpointIds);
      await tx.query('update patrol_routes set retired_at = null where id = $1', [routeId]);
      await audit(tx, user, communityId, 'patrol_route.reactivate', 'patrol_route', routeId, { routeId });
      return routeView(tx, routeId);
    });
  }

  private withCode({ codeVersion, ...point }: CheckpointRow) {
    return { ...point, code: this.codes.code(point.id, codeVersion) };
  }
}

async function audit(
  tx: Tx,
  user: AuthUser,
  communityId: string,
  action: string,
  entity: string,
  entityId: string,
  detail: Record<string, unknown>,
) {
  await writeAudit(tx, { actorUserId: user.id, communityId, action, entity, entityId, detail });
}

async function uniqueName<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ya hay un punto con ese nombre.');
    throw err;
  }
}

async function checkpointById(tx: Tx, id: string): Promise<CheckpointRow> {
  const { rows } = await tx.query<CheckpointRow>(`${CHECKPOINT_SELECT} where id = $1`, [id]);
  return rows[0];
}

async function requireCheckpoint(tx: Tx, id: string): Promise<CheckpointRow> {
  const found = await checkpointById(tx, id);
  if (!found) throw new NotFoundException('El punto no existe en este barrio.');
  return found;
}

async function requireRoute(tx: Tx, id: string): Promise<RouteRow> {
  const { rows } = await tx.query<RouteRow>(`${ROUTE_SELECT} where id = $1`, [id]);
  if (!rows[0]) throw new NotFoundException('El recorrido no existe en este barrio.');
  return rows[0];
}

/** Todos los puntos tienen que ser de este barrio y estar en servicio. */
async function requireUsableCheckpoints(tx: Tx, ids: string[]) {
  const { rows } = await tx.query<{ n: number }>(
    'select count(*)::int as n from checkpoints where id = any($1::uuid[]) and retired_at is null',
    [ids],
  );
  if (rows[0].n !== ids.length) throw new ConflictException('Algún punto no existe o está dado de baja.');
}

/** Los recorridos con el nombre de cada punto, en el orden del recorrido. Sin códigos. */
async function withCheckpoints(tx: Tx, routes: RouteRow[]) {
  const ids = [...new Set(routes.flatMap((r) => r.checkpointIds))];
  const { rows } = await tx.query<{ id: string; name: string; hint: string | null }>(
    'select id, name, hint from checkpoints where id = any($1::uuid[])',
    [ids],
  );
  const byId = new Map(rows.map((p) => [p.id, p]));
  return routes.map(({ checkpointIds, ...route }) => ({
    ...route,
    checkpoints: checkpointIds.map((id) => byId.get(id)).filter((p) => p !== undefined),
  }));
}

async function routeView(tx: Tx, id: string) {
  const { rows } = await tx.query<RouteRow>(`${ROUTE_SELECT} where id = $1`, [id]);
  return (await withCheckpoints(tx, rows))[0];
}
