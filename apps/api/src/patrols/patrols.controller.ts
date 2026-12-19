import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE, findOpenShift } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { isoDate } from '../registry/registry.controller';
import { CheckpointCodes } from './checkpoint-codes';

const startSchema = z.object({ routeId: z.string().uuid() }).strict();

const scanSchema = z
  .object({
    code: z
      .string()
      .max(40)
      .default('')
      .transform((v) => CheckpointCodes.normalize(v))
      .refine((v): v is string => v !== null, 'Escribí el código que figura en el punto.'),
  })
  .strict();

const endSchema = z.object({ note: optionalText(300) }).strict();

const daySchema = z.object({ date: isoDate }).strict();

interface RoundRow {
  id: string;
  routeId: string;
  routeName: string;
  guardName: string;
  startedAt: string;
  maxMinutes: number;
  checkpointIds: string[];
  endedAt: string | null;
  endNote: string | null;
  late: boolean;
}

const ROUND_SELECT = `
  select p.id, p.route_id as "routeId", p.route_name as "routeName", p.guard_name as "guardName",
         p.started_at as "startedAt", p.max_minutes as "maxMinutes", p.checkpoint_ids as "checkpointIds",
         e.ended_at as "endedAt", e.note as "endNote",
         coalesce(e.ended_at, now()) > p.started_at + make_interval(mins => p.max_minutes) as late
    from patrols p left join patrol_ends e on e.patrol_id = p.id`;

/**
 * Rondas: quien recorre el barrio (`patrols.walk`) empieza una ronda sobre un recorrido, marca
 * cada punto con el código impreso y la ronda termina sola con el último; si la corta antes,
 * dice por qué. El supervisor, el jefe y la administración ven las rondas de cada día.
 */
@Controller('communities/:communityId/patrols')
export class PatrolsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly codes: CheckpointCodes,
  ) {}

  @Post()
  @HttpCode(201)
  async start(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.walk', communityId);
    const { routeId } = parseBody(startSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows: routes } = await tx.query<{
        name: string;
        checkpointIds: string[];
        maxMinutes: number;
        retiredAt: string | null;
      }>(
        `select name, checkpoint_ids as "checkpointIds", max_minutes as "maxMinutes", retired_at as "retiredAt"
           from patrol_routes where id = $1`,
        [routeId],
      );
      const route = routes[0];
      if (!route) throw new NotFoundException('El recorrido no existe en este barrio.');
      if (route.retiredAt) throw new ConflictException('Ese recorrido está dado de baja.');
      // Ordena dos pedidos de la misma persona: una sola ronda en curso a la vez.
      await lock(tx, `patrol-guard:${user.id}`);
      if (await openRoundOf(tx, user.id)) {
        throw new ConflictException('Ya tenés una ronda en curso: terminala antes de empezar otra.');
      }
      const shift = await findOpenShift(tx, user.id);
      const { rows } = await tx.query<{ id: string }>(
        `insert into patrols (community_id, route_id, route_name, checkpoint_ids, max_minutes, shift_id, guard_user, guard_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
        [
          communityId,
          routeId,
          route.name,
          route.checkpointIds,
          route.maxMinutes,
          shift?.id ?? null,
          user.id,
          user.fullName,
        ],
      );
      await audit(tx, user, communityId, 'patrol.start', rows[0].id, { patrolId: rows[0].id, routeId });
      return (await roundViews(tx, [await roundById(tx, rows[0].id)]))[0];
    });
  }

  /** La ronda en curso de quien pregunta, si tiene una. */
  @Get('current')
  async current(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'patrols.walk', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const id = await openRoundOf(tx, user.id);
      return { round: id ? (await roundViews(tx, [await roundById(tx, id)]))[0] : null };
    });
  }

  /** Las rondas que empezaron un día, en hora de Argentina, la más nueva primero. */
  @Get()
  async ofDay(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'patrols.view_all', communityId);
    const { date } = parseBody(daySchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<RoundRow>(
        `${ROUND_SELECT} where (p.started_at at time zone '${TIME_ZONE}')::date = $1::date
          order by p.started_at desc, p.id limit 500`,
        [date],
      );
      return roundViews(tx, rows);
    });
  }

  @Post(':patrolId/scans')
  @HttpCode(201)
  async scan(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('patrolId', ParseUUIDPipe) patrolId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.walk', communityId);
    const { code } = parseBody(scanSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const round = await requireOwnOpenRound(tx, user, patrolId);
      const checkpointId = await this.checkpointByCode(tx, code);
      if (!checkpointId) throw new NotFoundException('Ese código no es de ningún punto de control del barrio.');
      if (!round.checkpointIds.includes(checkpointId)) throw new ConflictException('Ese punto no es de esta ronda.');
      const inserted = await tx.query(
        `insert into patrol_scans (community_id, patrol_id, checkpoint_id) values ($1, $2, $3)
         on conflict (patrol_id, checkpoint_id) do nothing returning id`,
        [communityId, patrolId, checkpointId],
      );
      if (!inserted.rows[0]) throw new ConflictException('Ese punto ya lo marcaste en esta ronda.');
      const scanned = await scannedCount(tx, patrolId);
      if (scanned === round.checkpointIds.length) {
        // Con el último punto marcado, la ronda termina sola.
        await tx.query('insert into patrol_ends (community_id, patrol_id) values ($1, $2)', [communityId, patrolId]);
        await audit(tx, user, communityId, 'patrol.end', patrolId, { patrolId, status: 'completed', missing: 0 });
      }
      return (await roundViews(tx, [await roundById(tx, patrolId)]))[0];
    });
  }

  @Post(':patrolId/end')
  @HttpCode(201)
  async end(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('patrolId', ParseUUIDPipe) patrolId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'patrols.walk', communityId);
    const { note } = parseBody(endSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const round = await requireOwnOpenRound(tx, user, patrolId);
      const missing = round.checkpointIds.length - (await scannedCount(tx, patrolId));
      if (missing > 0 && !note) throw new BadRequestException('Escribí por qué no pasaste por todos los puntos.');
      await tx.query('insert into patrol_ends (community_id, patrol_id, note) values ($1, $2, $3)', [
        communityId,
        patrolId,
        note,
      ]);
      await audit(tx, user, communityId, 'patrol.end', patrolId, {
        patrolId,
        status: missing > 0 ? 'incomplete' : 'completed',
        missing,
      });
      return (await roundViews(tx, [await roundById(tx, patrolId)]))[0];
    });
  }

  /** El punto al que corresponde un código, de los de este barrio; null si no es de ninguno. */
  private async checkpointByCode(tx: Tx, code: string): Promise<string | null> {
    const { rows } = await tx.query<{ id: string; version: number }>(
      'select id, code_version as version from checkpoints',
    );
    return rows.find((p) => this.codes.code(p.id, p.version) === code)?.id ?? null;
  }
}

async function audit(
  tx: Tx,
  user: AuthUser,
  communityId: string,
  action: string,
  patrolId: string,
  detail: Record<string, unknown>,
) {
  await writeAudit(tx, { actorUserId: user.id, communityId, action, entity: 'patrol', entityId: patrolId, detail });
}

async function openRoundOf(tx: Tx, userId: string): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `select p.id from patrols p left join patrol_ends e on e.patrol_id = p.id
      where p.guard_user = $1 and e.id is null order by p.started_at desc limit 1`,
    [userId],
  );
  return rows[0]?.id ?? null;
}

async function roundById(tx: Tx, id: string): Promise<RoundRow> {
  const { rows } = await tx.query<RoundRow>(`${ROUND_SELECT} where p.id = $1`, [id]);
  return rows[0];
}

/** Solo quien la empezó marca o termina una ronda, y solo mientras sigue en curso. */
async function requireOwnOpenRound(tx: Tx, user: AuthUser, patrolId: string): Promise<RoundRow> {
  const { rows } = await tx.query<{ id: string }>('select id from patrols where id = $1 and guard_user = $2', [
    patrolId,
    user.id,
  ]);
  if (!rows[0]) throw new NotFoundException('La ronda no existe en este barrio.');
  // Ordena las marcas y el final de una misma ronda.
  await lock(tx, `patrol:${patrolId}`);
  const round = await roundById(tx, patrolId);
  if (round.endedAt) throw new ConflictException('Esa ronda ya terminó.');
  return round;
}

async function scannedCount(tx: Tx, patrolId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>('select count(*)::int as n from patrol_scans where patrol_id = $1', [
    patrolId,
  ]);
  return rows[0].n;
}

/** Cada ronda con sus puntos en orden, cuándo se marcó cada uno y cómo terminó. */
async function roundViews(tx: Tx, rounds: RoundRow[]) {
  if (rounds.length === 0) return [];
  const ids = rounds.map((r) => r.id);
  const scans = await tx.query<{ patrolId: string; checkpointId: string; scannedAt: string }>(
    `select patrol_id as "patrolId", checkpoint_id as "checkpointId", scanned_at as "scannedAt"
       from patrol_scans where patrol_id = any($1::uuid[])`,
    [ids],
  );
  const names = await tx.query<{ id: string; name: string }>(
    'select id, name from checkpoints where id = any($1::uuid[])',
    [[...new Set(rounds.flatMap((r) => r.checkpointIds))]],
  );
  const nameOf = new Map(names.rows.map((p) => [p.id, p.name]));
  const scannedAt = new Map(scans.rows.map((s) => [`${s.patrolId}:${s.checkpointId}`, s.scannedAt]));
  return rounds.map(({ checkpointIds, ...round }) => {
    const points = checkpointIds.map((checkpointId) => ({
      checkpointId,
      name: nameOf.get(checkpointId) ?? '',
      scannedAt: scannedAt.get(`${round.id}:${checkpointId}`) ?? null,
    }));
    const scanned = points.filter((p) => p.scannedAt !== null).length;
    const status = !round.endedAt ? 'in_progress' : scanned === points.length ? 'completed' : 'incomplete';
    return { ...round, status, scanned, total: points.length, points };
  });
}
