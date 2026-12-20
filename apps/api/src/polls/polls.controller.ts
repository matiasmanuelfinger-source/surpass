import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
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
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { samePersonAs } from '../registry/person-merge';

export const POLL_KINDS = ['per_person', 'per_unit'] as const;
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
  })
  .strict();

const voteSchema = z.object({ optionId: z.string().uuid(), lotId: z.string().uuid().optional() }).strict();

const POLL_SELECT = `
  select p.id, p.title, p.description, p.kind, p.closes_at as "closesAt", p.created_at as "createdAt",
         p.created_by_name as "createdByName",
         case when c.id is not null or p.closes_at <= now() then 'closed' else 'open' end as status,
         case when c.id is not null then c.closed_at when p.closes_at <= now() then p.closes_at end as "closedAt",
         c.closed_by_name as "closedByName",
         (select json_agg(json_build_object('id', o.id, 'label', o.label) order by o.position)
            from poll_options o where o.poll_id = p.id) as options,
         (select json_agg(json_build_object(
                   'optionId', o.id, 'label', o.label,
                   'votes', (select count(*)::int from poll_ballots b where b.option_id = o.id))
                 order by o.position)
            from poll_options o where o.poll_id = p.id) as results,
         (select count(*)::int from poll_participations x where x.poll_id = p.id) as votes
    from polls p
    left join poll_closures c on c.poll_id = p.id`;

interface PollRow {
  id: string;
  kind: (typeof POLL_KINDS)[number];
  status: 'open' | 'closed';
  results: unknown;
  votes: number | null;
  [key: string]: unknown;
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
      const { rows } = await tx.query<{ id: string }>(
        `insert into polls (community_id, title, description, kind, closes_at, created_by, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [communityId, input.title, input.description, input.kind, input.closesAt, user.id, user.fullName],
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
        detail: { pollId, kind: input.kind, closesAt: input.closesAt },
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
      await tx.query('insert into poll_ballots (community_id, poll_id, option_id) values ($1, $2, $3)', [
        communityId,
        pollId,
        input.optionId,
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
  const { rows } = await tx.query<{ kind: PollRow['kind']; closed: boolean }>(
    `select p.kind, (p.closes_at <= now() or exists (select 1 from poll_closures c where c.poll_id = p.id)) as closed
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
    const view: Record<string, unknown> = {
      ...poll,
      results: hidden ? null : poll.results,
      votes: hidden ? null : poll.votes,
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
