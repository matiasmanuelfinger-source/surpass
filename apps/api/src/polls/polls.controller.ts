import { PushService } from '../push/push.service';
import { residentUsers, shortWhen } from '../push/recipients';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { samePersonAs } from '../registry/person-merge';

export const POLL_KINDS = ['per_person', 'per_unit'] as const;
/** Cómo cuenta cada voto de una votación por UF: uno por UF, o el coeficiente de expensas de la UF. */
export const POLL_WEIGHTINGS = ['unit', 'share', 'both', 'area'] as const;
type Weighting = (typeof POLL_WEIGHTINGS)[number];
/** La columna de la UF con que cuenta cada voto: el coeficiente o la superficie. */
const weightColumn = (weighting: Weighting) => (weighting === 'area' ? 'area_m2' : 'fee_share');
/** Qué hace falta para ganar: la más votada, más de la mitad, dos tercios o todos. */
export const POLL_MAJORITIES = ['plurality', 'absolute', 'two_thirds', 'unanimous'] as const;
/** Sobre qué se cuenta la mayoría: lo votado o todo lo habilitado al publicar. */
export const MAJORITY_BASES = ['votes', 'eligible'] as const;
/** Una votación dura hasta 90 días. */
const MAX_DAYS = 90;
/** Los vecinos ven las votaciones cerradas de los últimos 60 días, con su resultado. */
const CLOSED_VISIBLE_DAYS = 60;

const createSchema = z
  .object({
    title: z
      .string()
      .trim()
      .max(200)
      .default('')
      .refine((v) => v !== '', 'Escribí la pregunta.'),
    description: optionalText(2000),
    kind: z.enum(POLL_KINDS),
    options: z
      .array(z.string().trim().min(1, 'Hay una opción vacía.').max(120))
      .min(2, 'Poné al menos dos opciones.')
      .max(10, 'Pueden ser hasta diez opciones.')
      .refine(
        (list) => new Set(list.map((o) => o.toLocaleLowerCase('es'))).size === list.length,
        'Hay opciones repetidas.',
      ),
    closesAt: z.iso.datetime({ offset: true, message: 'Esa fecha y hora de cierre no es válida.' }),
    weighting: z.enum(POLL_WEIGHTINGS).default('unit'),
    quorumPercent: z
      .number()
      .gt(0, 'El quórum tiene que ser más de 0 %.')
      .max(100, 'El quórum puede ser hasta el 100 %.')
      .nullable()
      .default(null),
    majority: z.enum(POLL_MAJORITIES).default('plurality'),
    majorityBase: z.enum(MAJORITY_BASES).default('votes'),
  })
  .strict()
  .superRefine((poll, ctx) => {
    if (poll.kind === 'per_unit') return;
    if (poll.majority !== 'plurality' || poll.majorityBase !== 'votes') {
      ctx.addIssue({
        code: 'custom',
        path: ['majority'],
        message: 'Las mayorías especiales son para las votaciones por UF.',
      });
    }
    if (poll.weighting !== 'unit') {
      ctx.addIssue({
        code: 'custom',
        path: ['weighting'],
        message:
          poll.weighting === 'area'
            ? 'Por superficie se vota solo en una votación por UF.'
            : 'Por coeficiente se vota solo en una votación por UF.',
      });
    }
    if (poll.quorumPercent !== null) {
      ctx.addIssue({ code: 'custom', path: ['quorumPercent'], message: 'El quórum es para las votaciones por UF.' });
    }
  });

const voteSchema = z.object({ optionId: z.string().uuid(), lotId: z.string().uuid().optional() }).strict();

const POLL_SELECT = `
  select p.id, p.title, p.description, p.kind, p.closes_at as "closesAt", p.created_at as "createdAt",
         p.weighting, p.quorum_percent::float8 as "quorumPercent", p.eligible_units as "eligibleUnits",
         p.eligible_share::float8 as "eligibleShare",
         p.majority, p.majority_base as "majorityBase",
         p.created_by_name as "createdByName",
         case when c.id is not null or p.closes_at <= now() then 'closed' else 'open' end as status,
         case when c.id is not null then c.closed_at when p.closes_at <= now() then p.closes_at end as "closedAt",
         c.closed_by_name as "closedByName",
         (select json_agg(json_build_object('id', o.id, 'label', o.label) order by o.position)
            from poll_options o where o.poll_id = p.id) as options,
         (select json_agg(json_build_object(
                   'optionId', o.id, 'label', o.label,
                   'votes', (select count(*)::int from poll_ballots b where b.option_id = o.id),
                   'weight', case when p.weighting <> 'unit' then
                     (select coalesce(sum(b.weight), 0)::float8 from poll_ballots b where b.option_id = o.id) end)
                 order by o.position)
            from poll_options o where o.poll_id = p.id) as results,
         (select count(*)::int from poll_participations x where x.poll_id = p.id) as votes,
         case when p.weighting <> 'unit' then
           (select coalesce(sum(b.weight), 0)::float8 from poll_ballots b where b.poll_id = p.id) end as "votedShare"
    from polls p
    left join poll_closures c on c.poll_id = p.id`;

interface PollRow {
  id: string;
  kind: (typeof POLL_KINDS)[number];
  weighting: (typeof POLL_WEIGHTINGS)[number];
  status: 'open' | 'closed';
  quorumPercent: number | null;
  majority: (typeof POLL_MAJORITIES)[number];
  majorityBase: (typeof MAJORITY_BASES)[number];
  eligibleUnits: number | null;
  eligibleShare: number | null;
  results: { optionId: string; votes: number; weight: number | null }[] | null;
  votes: number;
  votedShare: number | null;
  [key: string]: unknown;
}

type Count = 'unit' | 'share';

/** De qué maneras se cuenta: por UF, por coeficiente o las dos a la vez (doble exigencia). */
const countsOf = (poll: PollRow): Count[] =>
  poll.weighting === 'both' ? ['unit', 'share'] : [poll.weighting === 'unit' ? 'unit' : 'share'];

/**
 * Si se llegó al quórum: lo que votó (UF o coeficiente) contra la parte pedida de lo habilitado al
 * publicar; con doble exigencia, de las dos maneras. Sin quórum pedido, nulo.
 */
export function quorumReached(poll: PollRow): boolean | null {
  if (poll.quorumPercent === null) return null;
  const percent = poll.quorumPercent;
  return countsOf(poll).every((count) =>
    count === 'share'
      ? (poll.votedShare ?? 0) * 100 >= percent * (poll.eligibleShare ?? 0) - 1e-9
      : poll.votes * 100 >= percent * (poll.eligibleUnits ?? 0),
  );
}

const scoreOf = (count: Count, r: NonNullable<PollRow['results']>[number]) =>
  count === 'share' ? (r.weight ?? 0) : r.votes;

/** La opción más votada contada de esa manera, si es una sola y tiene votos. */
function leaderOf(poll: PollRow, count: Count): { optionId: string; score: number } | null {
  const results = poll.results ?? [];
  const top = Math.max(0, ...results.map((r) => scoreOf(count, r)));
  const leaders = results.filter((r) => Math.abs(scoreOf(count, r) - top) < 1e-9);
  return top > 0 && leaders.length === 1 ? { optionId: leaders[0].optionId, score: top } : null;
}

/**
 * La más votada, si es la misma de todas las maneras en que se cuenta. Con doble exigencia, si por
 * UF gana una y por coeficiente otra, ninguna.
 */
function commonLeader(poll: PollRow): string | null {
  const ids = countsOf(poll).map((count) => leaderOf(poll, count)?.optionId ?? null);
  return ids.every((id) => id !== null && id === ids[0]) ? ids[0] : null;
}

/** Con doble exigencia y cerrada: si por UF y por coeficiente ganó la misma. Si no, nulo. */
export function countsAgree(poll: PollRow): boolean | null {
  if (poll.weighting !== 'both' || poll.status !== 'closed') return null;
  return commonLeader(poll) !== null;
}

/**
 * Si la más votada juntó la mayoría especial pedida, al cerrar: sobre lo votado o sobre lo
 * habilitado (UF o coeficiente); con doble exigencia, de las dos maneras. Sin mayoría especial, o
 * mientras está abierta, nulo.
 */
export function majorityReached(poll: PollRow): boolean | null {
  if (poll.majority === 'plurality' || poll.status !== 'closed') return null;
  const leaderId = commonLeader(poll);
  if (!leaderId) return false;
  const eps = 1e-9;
  return countsOf(poll).every((count) => {
    const result = (poll.results ?? []).find((r) => r.optionId === leaderId)!;
    const score = scoreOf(count, result);
    const share = count === 'share';
    const total =
      poll.majorityBase === 'eligible'
        ? share
          ? (poll.eligibleShare ?? 0)
          : (poll.eligibleUnits ?? 0)
        : share
          ? (poll.votedShare ?? 0)
          : poll.votes;
    if (poll.majority === 'absolute') return score * 2 > total + eps;
    if (poll.majority === 'two_thirds') return score * 3 >= total * 2 - eps;
    return score >= total - eps;
  });
}

/**
 * La opción que ganó, al cerrar: la única con más votos (o más coeficiente, si se vota por
 * coeficiente; la misma de las dos maneras, con doble exigencia), con la mayoría especial si se
 * pidió. Con empate, sin votos, sin quórum o sin la mayoría, ninguna.
 */
export function winnerOf(poll: PollRow): string | null {
  if (poll.status !== 'closed' || quorumReached(poll) === false || majorityReached(poll) === false) return null;
  return commonLeader(poll);
}

/**
 * Encuestas y votaciones del barrio. La administración publica y puede cerrar antes; votan los
 * residentes vigentes. El voto es secreto y no se cambia; el resultado lo ven los vecinos al cerrar.
 */
@Controller('communities/:communityId/polls')
export class PollsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post()
  @HttpCode(201)
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'polls.manage', communityId);
    const input = parseBody(createSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows: when } = await tx.query<{ past: boolean; far: boolean }>(
        `select $1::timestamptz <= now() as past, $1::timestamptz > now() + make_interval(days => $2) as far`,
        [input.closesAt, MAX_DAYS],
      );
      if (when[0].past) throw new BadRequestException('El cierre tiene que ser más adelante.');
      if (when[0].far) throw new BadRequestException(`La votación puede durar hasta ${MAX_DAYS} días.`);
      // Las UF habilitadas (activas y con un residente vigente) y su coeficiente quedan fijas al publicar.
      const column = weightColumn(input.weighting);
      const eligible =
        input.kind === 'per_unit'
          ? (
              await tx.query<{ units: number; unitsWithShare: number; share: number }>(
                `select count(*)::int as units, (count(*) filter (where l.${column} > 0))::int as "unitsWithShare",
                        coalesce(sum(l.${column}) filter (where l.${column} > 0), 0)::float8 as share
                   from lots l
                  where l.retired_at is null
                    and exists (select 1 from lot_links k
                                 where k.lot_id = l.id and k.kind = any($1::text[]) and ${linkIsCurrent('k')})`,
                [RESIDENT_KINDS],
              )
            ).rows[0]
          : null;
      if (input.weighting !== 'unit' && !(eligible && eligible.share > 0)) {
        throw new BadRequestException(
          input.weighting === 'area'
            ? 'Cargá la superficie de las UF en el padrón antes de votar por superficie.'
            : 'Cargá el coeficiente de las UF en Expensas antes de votar por coeficiente.',
        );
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into polls (community_id, title, description, kind, closes_at, created_by, created_by_name,
                            weighting, quorum_percent, eligible_units, eligible_share, majority, majority_base)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [
          communityId,
          input.title,
          input.description,
          input.kind,
          input.closesAt,
          user.id,
          user.fullName,
          input.weighting,
          input.quorumPercent,
          // Con doble exigencia vota solo una UF con coeficiente: las habilitadas son esas.
          (input.weighting === 'both' ? eligible?.unitsWithShare : eligible?.units) ?? null,
          input.weighting !== 'unit' ? eligible!.share : null,
          input.majority,
          input.majorityBase,
        ],
      );
      const pollId = rows[0].id;
      await tx.query(
        `insert into poll_options (community_id, poll_id, position, label)
         select $1, $2, n, label from unnest($3::text[]) with ordinality as o (label, n)`,
        [communityId, pollId, input.options],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'poll.create',
        entity: 'poll',
        entityId: pollId,
        detail: {
          pollId,
          kind: input.kind,
          closesAt: input.closesAt,
          weighting: input.weighting,
          ...(input.quorumPercent !== null ? { quorumPercent: input.quorumPercent } : {}),
          ...(input.majority !== 'plurality' ? { majority: input.majority, majorityBase: input.majorityBase } : {}),
        },
      });
      this.push.notifyAfter(tx, await residentUsers(tx, communityId), {
        title: input.kind === 'per_unit' ? 'Nueva votación' : 'Nueva encuesta',
        body: `«${input.title}». Se puede votar hasta el ${await shortWhen(tx, input.closesAt)}.`,
        url: `/b/${communityId}/votaciones`,
        tag: `votacion-${pollId}`,
        topic: 'polls',
      });
      return (await pollsFor(tx, user, { manage: true, vote: false }, [pollId]))[0];
    });
  }

  /**
   * La administración ve todas, con el conteo en vivo. Un vecino ve las abiertas y las cerradas
   * hace poco, con el resultado solo al cerrar, y si ya votó (él o su UF).
   */
  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    const granted = await this.access.assertAny(user, ['polls.manage', 'polls.vote'], communityId);
    const can = { manage: granted.has('polls.manage'), vote: granted.has('polls.vote') };
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        can.manage
          ? `select p.id from polls p order by p.closes_at desc, p.id limit 200`
          : `select p.id from polls p left join poll_closures c on c.poll_id = p.id
              where coalesce(c.closed_at, p.closes_at) > now() - make_interval(days => $1)
              order by p.closes_at desc, p.id limit 100`,
        can.manage ? [] : [CLOSED_VISIBLE_DAYS],
      );
      return pollsFor(
        tx,
        user,
        can,
        rows.map((r) => r.id),
      );
    });
  }

  @Post(':pollId/votes')
  @HttpCode(201)
  async vote(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('pollId', ParseUUIDPipe) pollId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'polls.vote', communityId);
    const input = parseBody(voteSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      // Ordena los votos de una misma votación con su cierre: ninguno entra después.
      await lock(tx, `poll:${pollId}`);
      const poll = await stateOf(tx, pollId);
      if (poll.closed) throw new ConflictException('La votación está cerrada.');
      const option = await tx.query('select 1 from poll_options where id = $1 and poll_id = $2', [
        input.optionId,
        pollId,
      ]);
      if (!option.rows[0]) throw new BadRequestException('Esa opción no es de esta votación.');

      let personId: string;
      let lotId: string | null = null;
      // En una votación por coeficiente, la boleta lleva el coeficiente de la UF al votar.
      let weight: number | null = null;
      if (poll.kind === 'per_unit') {
        if (!input.lotId) throw new BadRequestException('Elegí por qué UF votás.');
        const link = await residentLink(tx, user.id, input.lotId);
        if (!link) throw new ForbiddenException('Solo vota un residente vigente de esa UF.');
        const voted = await tx.query('select 1 from poll_participations where poll_id = $1 and lot_id = $2', [
          pollId,
          input.lotId,
        ]);
        if (voted.rows[0]) throw new ConflictException('Tu UF ya votó.');
        personId = link.personId;
        lotId = input.lotId;
        if (poll.weighting !== 'unit') {
          const { rows: lot } = await tx.query<{ code: string; share: number | null }>(
            `select code, ${weightColumn(poll.weighting)}::float8 as share from lots where id = $1`,
            [lotId],
          );
          if (!(lot[0]?.share && lot[0].share > 0)) {
            throw new BadRequestException(
              poll.weighting === 'area'
                ? `La UF ${lot[0]?.code} no tiene la superficie cargada: no vota en una votación por superficie.`
                : `La UF ${lot[0]?.code} no tiene coeficiente cargado: no vota en una votación por coeficiente.`,
            );
          }
          weight = lot[0].share;
        }
      } else {
        const { rows } = await tx.query<{ id: string }>(
          `select p.id from persons p join lot_links k on k.person_id = p.id
            where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')} limit 1`,
          [user.id, RESIDENT_KINDS],
        );
        if (!rows[0]) throw new ForbiddenException('Solo votan los residentes del barrio.');
        personId = rows[0].id;
        const voted = await tx.query(
          `select 1 from poll_participations where poll_id = $1 and ${samePersonAs('person_id', '$2::uuid')} and lot_id is null`,
          [pollId, personId],
        );
        if (voted.rows[0]) throw new ConflictException('Ya votaste.');
      }

      await tx.query(
        'insert into poll_participations (community_id, poll_id, lot_id, person_id) values ($1, $2, $3, $4)',
        [communityId, pollId, lotId, personId],
      );
      await tx.query('insert into poll_ballots (community_id, poll_id, option_id, weight) values ($1, $2, $3, $4)', [
        communityId,
        pollId,
        input.optionId,
        weight,
      ]);
      // El voto es secreto: la auditoría dice que votó, nunca qué.
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'poll.vote',
        entity: 'poll',
        entityId: pollId,
        detail: lotId ? { pollId, lotId } : { pollId },
      });
      return (await pollsFor(tx, user, { manage: false, vote: true }, [pollId]))[0];
    });
  }

  /**
   * El acta de una votación cerrada: el resultado, el quórum y qué UF votaron (nunca qué votó
   * cada una). La lee la administración para imprimirla, y queda auditado.
   */
  @Get(':pollId/minutes')
  @Header('Cache-Control', 'private, no-store')
  async minutes(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('pollId', ParseUUIDPipe) pollId: string,
  ) {
    await this.access.assert(user, 'polls.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      if (!(await stateOf(tx, pollId)).closed) throw new ConflictException('El acta sale cuando la votación cierra.');
      const [poll] = await pollsFor(tx, user, { manage: true, vote: false }, [pollId]);
      const { rows } = await tx.query<{ code: string }>(
        `select l.code from poll_participations x join lots l on l.id = x.lot_id
          where x.poll_id = $1 order by length(l.code), l.code`,
        [pollId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'poll.minutes',
        entity: 'poll',
        entityId: pollId,
        detail: { pollId },
      });
      const { rows: now } = await tx.query<{ at: string }>('select now() as at');
      return { poll, votedLots: rows.map((r) => r.code), generatedAt: now[0].at };
    });
  }

  @Post(':pollId/close')
  @HttpCode(201)
  async close(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('pollId', ParseUUIDPipe) pollId: string,
  ) {
    await this.access.assert(user, 'polls.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await lock(tx, `poll:${pollId}`);
      if ((await stateOf(tx, pollId)).closed) throw new ConflictException('La votación ya está cerrada.');
      await tx.query(
        'insert into poll_closures (community_id, poll_id, closed_by, closed_by_name) values ($1, $2, $3, $4)',
        [communityId, pollId, user.id, user.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'poll.close',
        entity: 'poll',
        entityId: pollId,
        detail: { pollId },
      });
      return (await pollsFor(tx, user, { manage: true, vote: false }, [pollId]))[0];
    });
  }
}

async function stateOf(tx: Tx, pollId: string) {
  const { rows } = await tx.query<{ kind: PollRow['kind']; weighting: PollRow['weighting']; closed: boolean }>(
    `select p.kind, p.weighting, (p.closes_at <= now() or exists (select 1 from poll_closures c where c.poll_id = p.id)) as closed
       from polls p where p.id = $1`,
    [pollId],
  );
  if (!rows[0]) throw new NotFoundException('Esa votación no existe en este barrio.');
  return rows[0];
}

/** Las votaciones pedidas, en ese orden, con lo que la persona puede ver de cada una. */
async function pollsFor(tx: Tx, user: AuthUser, can: { manage: boolean; vote: boolean }, ids: string[]) {
  if (ids.length === 0) return [];
  const { rows } = await tx.query<PollRow>(
    `${POLL_SELECT} where p.id = any($1::uuid[]) order by array_position($1::uuid[], p.id)`,
    [ids],
  );
  // Las UF donde la persona es residente vigente, y su ficha, para decir si ya votó.
  const { rows: myLots } = can.vote
    ? await tx.query<{ lotId: string; code: string; personId: string }>(
        `select distinct on (l.id) l.id as "lotId", l.code, p.id as "personId"
           from persons p join lot_links k on k.person_id = p.id join lots l on l.id = k.lot_id
          where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')}
          order by l.id`,
        [user.id, RESIDENT_KINDS],
      )
    : { rows: [] };
  const { rows: mine } = can.vote
    ? await tx.query<{ pollId: string; lotId: string | null }>(
        `select x.poll_id as "pollId", x.lot_id as "lotId" from poll_participations x
          join persons p on p.id = x.person_id
          where x.poll_id = any($1::uuid[]) and (p.user_id = $2 or x.lot_id = any($3::uuid[]))`,
        [ids, user.id, myLots.map((l) => l.lotId)],
      )
    : { rows: [] };
  const sortedLots = [...myLots].sort((a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code));
  return rows.map((poll) => {
    const hidden = !can.manage && poll.status === 'open';
    const { votedShare, ...rest } = poll;
    const view: Record<string, unknown> = {
      ...rest,
      results: hidden ? null : poll.results,
      votes: hidden ? null : poll.votes,
      participation: hidden ? null : { units: poll.votes, share: votedShare },
      quorumReached: hidden ? null : quorumReached(poll),
      majorityReached: hidden ? null : majorityReached(poll),
      countsAgree: hidden ? null : countsAgree(poll),
      winnerOptionId: hidden ? null : winnerOf(poll),
    };
    if (!can.vote) return view;
    if (poll.kind === 'per_unit') {
      const lots = sortedLots.map((l) => ({
        lotId: l.lotId,
        code: l.code,
        voted: mine.some((m) => m.pollId === poll.id && m.lotId === l.lotId),
      }));
      return { ...view, myLots: lots, voted: lots.length > 0 && lots.every((l) => l.voted) };
    }
    return { ...view, myLots: null, voted: mine.some((m) => m.pollId === poll.id && m.lotId === null) };
  });
}
