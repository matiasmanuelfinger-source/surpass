import { PushService } from '../push/push.service';
import { lotCode, moneyText, residentUsers } from '../push/recipients';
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
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { optionalText } from '../common/fields';
import { checkPosition, insertPhotos, parsePhotos, photoAt, photoCount, photosField } from '../common/attached-photos';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { chargeFine } from '../fees/ledger';
import { LOT_RETIRED, RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { normalizePlate } from '../registry/normalize';

import { INFRACTION_CATEGORIES } from './infraction-categories';
import {
  FineSchedule,
  InfractionCategory,
  MAX_FINE,
  PRIOR_COUNT_SQL,
  fineScheduleOf,
  suggestedFine,
  withFineSchedule,
} from './fine-schedule';
export { INFRACTION_CATEGORIES };
export const INFRACTION_OUTCOMES = ['fined', 'warning', 'dismissed'] as const;
/** Lo que dice el aviso al vecino según cómo se resolvió el acta. */
const OUTCOME_TEXT: Record<(typeof INFRACTION_OUTCOMES)[number], (fine: number | null) => string> = {
  fined: (fine) => `Multa de ${moneyText(fine ?? 0)}: pasa a la cuenta de expensas de la UF.`,
  warning: () => 'Apercibimiento, sin multa.',
  dismissed: () => 'El acta quedó anulada.',
};
/** Un acta se labra sobre lo que pasó hace poco: hasta 30 días atrás, y nunca en el futuro. */
const MAX_AGE_DAYS = 30;
/** Margen por relojes desparejos entre el teléfono de la guardia y el servidor. */
const CLOCK_SLACK_MINUTES = 5;

/** Texto que tiene que venir escrito, con el mensaje que ve la persona si falta. */
const required = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max)
    .default('')
    .refine((v) => v !== '', message);

const reportSchema = z
  .object({
    lotId: z.string().uuid(),
    category: z.enum(INFRACTION_CATEGORIES),
    occurredAt: z.iso.datetime({ offset: true, message: 'Esa fecha y hora no es válida.' }),
    place: optionalText(120),
    description: required(2000, 'Contá qué pasó.'),
    plate: optionalText(12),
    photos: photosField('acta'),
  })
  .strict();

const appealSchema = z
  .object({ text: required(2000, 'Escribí tu descargo.'), photos: photosField('descargo') })
  .strict();

const decisionSchema = z
  .object({
    outcome: z.enum(INFRACTION_OUTCOMES),
    fineAmount: z.number().max(100_000_000).nullable().optional(),
    reason: required(1000, 'Escribí el motivo.'),
  })
  .strict()
  .superRefine((v, ctx) => {
    const amount = v.fineAmount ?? null;
    if (v.outcome === 'fined' && (amount === null || amount <= 0)) {
      ctx.addIssue({ code: 'custom', path: ['fineAmount'], message: 'Poné el monto de la multa.' });
    }
    if (v.outcome !== 'fined' && amount !== null) {
      ctx.addIssue({ code: 'custom', path: ['fineAmount'], message: 'Solo la multa lleva monto.' });
    }
  });

const listSchema = z.object({ status: z.enum(['pending', 'all']).default('pending') }).strict();

const amount = z
  .number()
  .gt(0, 'La multa tiene que ser más de $ 0.')
  .max(MAX_FINE, 'La multa es demasiado alta.')
  .refine((v) => Math.round(v * 100) === v * 100, 'Hasta dos decimales.')
  .nullable();
const scheduleSchema = z
  .object({ amounts: z.object(Object.fromEntries(INFRACTION_CATEGORIES.map((c) => [c, amount.optional()]))).strict() })
  .strict();

const STATUS = `case
    when d.outcome is not null then d.outcome
    when a.id is not null then 'appealed'
    else 'pending'
  end`;

const INFRACTION_SELECT = `
  select i.id, i.lot_id as "lotId", l.code as "lotCode", i.category, i.occurred_at as "occurredAt",
         i.place, i.description, i.plate, i.reported_by_name as "reportedByName", i.created_at as "createdAt",
         ${STATUS} as status, ${photoCount('infraction', 'i')} as photos,
         ${photoCount('appeal', 'i')} as "appealPhotos", ${PRIOR_COUNT_SQL} as "priorCount",
         case when a.id is null then null else json_build_object(
           'authorName', a.author_name, 'text', a.text, 'createdAt', a.created_at) end as appeal,
         case when d.id is null then null else json_build_object(
           'outcome', d.outcome, 'fineAmount', d.fine_amount::float8, 'reason', d.reason,
           'decidedByName', d.decided_by_name, 'decidedAt', d.decided_at) end as decision
    from infractions i
    join lots l on l.id = i.lot_id
    left join infraction_appeals a on a.infraction_id = i.id
    left join infraction_decisions d on d.infraction_id = i.id`;

/**
 * Infracciones al reglamento. La guardia o la administración labran el acta contra una UF; los
 * residentes de esa UF la ven y pueden mandar un descargo; la administración la resuelve.
 */
@Controller('communities/:communityId/infractions')
export class InfractionsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post()
  @HttpCode(201)
  async report(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'infractions.report', communityId);
    const input = parseBody(reportSchema, body);
    const photos = parsePhotos(input.photos);
    return this.db.withCommunity(communityId, async (tx) => {
      const lot = await tx.query<{ retired: boolean }>('select retired_at is not null as retired from lots where id = $1', [
        input.lotId,
      ]);
      if (!lot.rows[0]) throw new NotFoundException('Esa UF no existe en este barrio.');
      if (lot.rows[0].retired) throw new ConflictException(LOT_RETIRED);
      const { rows: when } = await tx.query<{ future: boolean; old: boolean }>(
        `select $1::timestamptz > now() + make_interval(mins => $2) as future,
                $1::timestamptz < now() - make_interval(days => $3) as old`,
        [input.occurredAt, CLOCK_SLACK_MINUTES, MAX_AGE_DAYS],
      );
      if (when[0].future) throw new BadRequestException('La hora de la infracción no puede ser futura.');
      if (when[0].old)
        throw new BadRequestException(`Solo se cargan infracciones de los últimos ${MAX_AGE_DAYS} días.`);
      const plate = input.plate ? normalizePlate(input.plate) || null : null;
      const { rows } = await tx.query<{ id: string }>(
        `insert into infractions (community_id, lot_id, category, occurred_at, place, description, plate, reported_by, reported_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [
          communityId,
          input.lotId,
          input.category,
          input.occurredAt,
          input.place,
          input.description,
          plate,
          user.id,
          user.fullName,
        ],
      );
      const infractionId = rows[0].id;
      await insertPhotos(tx, 'infraction', communityId, infractionId, photos);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'infraction.report',
        entity: 'infraction',
        entityId: infractionId,
        detail: { infractionId, lotId: input.lotId, category: input.category, photos: photos.length },
      });
      this.push.notifyAfter(tx, await residentUsers(tx, communityId, [input.lotId]), {
        title: `Acta a la UF ${await lotCode(tx, input.lotId)}`,
        body: 'Labraron un acta de infracción. Podés leerla y hacer tu descargo.',
        url: `/b/${communityId}/infracciones/${infractionId}`,
        tag: `acta-${infractionId}`,
        topic: 'infractions',
      });
      const view = await infractionView(tx, infractionId);
      return (await this.access.has(user, 'infractions.view_all', communityId))
        ? withSuggestion(await scheduleIn(tx, communityId), [view])[0]
        : forResident(view);
    });
  }

  /** Lo pendiente (el acta más vieja primero) o todo, con lo pendiente arriba. */
  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'infractions.view_all', communityId);
    const { status } = parseBody(listSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<InfractionRow>(
        status === 'pending'
          ? `select * from (${INFRACTION_SELECT}) x where status in ('pending', 'appealed')
              order by "occurredAt", id limit 500`
          : `select * from (${INFRACTION_SELECT}) x
              order by (status in ('pending', 'appealed')) desc, "occurredAt" desc, id limit 300`,
      );
      return withSuggestion(await scheduleIn(tx, communityId), rows);
    });
  }

  /** Las UF del barrio para elegir en el acta: solo su número, sin quién vive en cada una. */
  @Get('lots')
  async lots(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'infractions.report', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query('select id, code from lots where retired_at is null order by length(code), code, id');
      return rows;
    });
  }

  /** Las actas de las UF donde la persona es residente vigente, la más nueva primero. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'infractions.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<InfractionRow>(
        `${INFRACTION_SELECT}
          where i.lot_id in (select k.lot_id from persons p join lot_links k on k.person_id = p.id
                              where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
          order by i.occurred_at desc, i.id
          limit 100`,
        [user.id, RESIDENT_KINDS],
      );
      return rows.map(forResident);
    });
  }

  /** El reglamento de multas: cuánto es la de cada tipo. Lo lee quien ve las actas. */
  @Get('fine-schedule')
  async fineSchedule(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'infractions.view_all', communityId);
    return this.db.withCommunity(communityId, async (tx) => ({ amounts: await scheduleIn(tx, communityId) }));
  }

  /** Cambia los montos que llegan; null borra el de ese tipo. Lo cambia quien resuelve las actas. */
  @Put('fine-schedule')
  async saveFineSchedule(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'infractions.manage', communityId);
    const { amounts } = parseBody(scheduleSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      // Con la fila tomada, dos cambios a la vez no se pisan.
      const { rows } = await tx.query<{ settings: unknown }>(
        'select settings from communities where id = $1 for update',
        [communityId],
      );
      const before = fineScheduleOf(rows[0].settings);
      const after = { ...before } as FineSchedule;
      for (const category of INFRACTION_CATEGORIES) {
        const sent = (amounts as Record<string, number | null | undefined>)[category];
        if (sent !== undefined) after[category] = sent;
      }
      const changed = Object.fromEntries(
        INFRACTION_CATEGORIES.filter((c) => before[c] !== after[c]).map((c) => [
          `fine_${c}`,
          { from: before[c], to: after[c] },
        ]),
      );
      await tx.query('update communities set settings = $2 where id = $1', [
        communityId,
        JSON.stringify(withFineSchedule(rows[0].settings, after)),
      ]);
      if (Object.keys(changed).length > 0) {
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'infraction.fine_schedule',
          entity: 'community',
          entityId: communityId,
          detail: { changed },
        });
      }
      return { amounts: after };
    });
  }

  @Get(':infractionId')
  async detail(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('infractionId', ParseUUIDPipe) infractionId: string,
  ) {
    const granted = await this.access.assertAny(
      user,
      ['infractions.view_all', 'infractions.view_own_lot'],
      communityId,
    );
    return this.db.withCommunity(communityId, async (tx) => {
      await requireVisible(tx, user, granted, infractionId);
      const view = await infractionView(tx, infractionId);
      return granted.has('infractions.view_all')
        ? withSuggestion(await scheduleIn(tx, communityId), [view])[0]
        : forResident(view);
    });
  }


  /** Una foto del acta. La ven quienes ven el acta: la administración y la UF que la recibe. */
  @Get(':infractionId/photos/:position')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('infractionId', ParseUUIDPipe) infractionId: string,
    @Param('position', ParseIntPipe) position: number,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(
      user,
      ['infractions.view_all', 'infractions.view_own_lot'],
      communityId,
    );
    checkPosition(position, 'acta');
    const content = await this.db.withCommunity(communityId, async (tx) => {
      await requireVisible(tx, user, granted, infractionId);
      return photoAt(tx, 'infraction', infractionId, position);
    });
    if (!content) throw new NotFoundException('Esa acta no tiene esa foto.');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  /** Una foto del descargo. La ven quienes ven el acta. */
  @Get(':infractionId/appeal-photos/:position')
  @Header('Cache-Control', 'private, no-store')
  async appealPhoto(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('infractionId', ParseUUIDPipe) infractionId: string,
    @Param('position', ParseIntPipe) position: number,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(
      user,
      ['infractions.view_all', 'infractions.view_own_lot'],
      communityId,
    );
    checkPosition(position, 'descargo');
    const content = await this.db.withCommunity(communityId, async (tx) => {
      await requireVisible(tx, user, granted, infractionId);
      return photoAt(tx, 'appeal', infractionId, position);
    });
    if (!content) throw new NotFoundException('Ese descargo no tiene esa foto.');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  /** El descargo de la UF: lo manda un residente vigente, una sola vez y antes de que se resuelva. */
  @Post(':infractionId/appeal')
  @HttpCode(201)
  async appeal(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('infractionId', ParseUUIDPipe) infractionId: string,
    @Body() body: unknown,
  ) {
    const granted = await this.access.assertAny(user, ['infractions.view_own_lot'], communityId);
    const { text, photos: sentPhotos } = parseBody(appealSchema, body);
    const photos = parsePhotos(sentPhotos);
    return this.db.withCommunity(communityId, async (tx) => {
      const link = await requireVisible(tx, user, granted, infractionId);
      if (!link) throw new NotFoundException('Esa infracción no existe en este barrio.');
      // Ordena descargo y resolución de una misma acta: no se cruzan.
      await lock(tx, `infraction:${infractionId}`);
      const state = await stateOf(tx, infractionId);
      if (state.decided)
        throw new ConflictException('Esa infracción ya está resuelta: el descargo ya no se puede mandar.');
      if (state.appealed) throw new ConflictException('Esa infracción ya tiene descargo.');
      await tx.query(
        `insert into infraction_appeals (community_id, infraction_id, text, author_user, author_name)
         values ($1, $2, $3, $4, $5)`,
        [communityId, infractionId, text, user.id, link.fullName],
      );
      await insertPhotos(tx, 'appeal', communityId, infractionId, photos);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'infraction.appeal',
        entity: 'infraction',
        entityId: infractionId,
        detail: { infractionId, photos: photos.length },
      });
      return forResident(await infractionView(tx, infractionId));
    });
  }

  @Post(':infractionId/decision')
  @HttpCode(201)
  async decide(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('infractionId', ParseUUIDPipe) infractionId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'infractions.manage', communityId);
    const input = parseBody(decisionSchema, body);
    const fineAmount = input.outcome === 'fined' ? Math.round((input.fineAmount as number) * 100) / 100 : null;
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query('select 1 from infractions where id = $1', [infractionId]);
      if (!found.rows[0]) throw new NotFoundException('Esa infracción no existe en este barrio.');
      await lock(tx, `infraction:${infractionId}`);
      if ((await stateOf(tx, infractionId)).decided) throw new ConflictException('Esa infracción ya está resuelta.');
      await tx.query(
        `insert into infraction_decisions (community_id, infraction_id, outcome, fine_amount, reason, decided_by, decided_by_name)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [communityId, infractionId, input.outcome, fineAmount, input.reason, user.id, user.fullName],
      );
      // La multa pasa sola a la cuenta de la UF, en la misma transacción.
      if (fineAmount !== null) await chargeFine(tx, user, communityId, infractionId, fineAmount);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'infraction.decide',
        entity: 'infraction',
        entityId: infractionId,
        detail: { infractionId, outcome: input.outcome, fineAmount },
      });
      const { rows: about } = await tx.query<{ lotId: string }>('select lot_id as "lotId" from infractions where id = $1', [
        infractionId,
      ]);
      this.push.notifyAfter(tx, await residentUsers(tx, communityId, [about[0].lotId]), {
        title: `Resolvieron el acta de la UF ${await lotCode(tx, about[0].lotId)}`,
        body: OUTCOME_TEXT[input.outcome](fineAmount),
        url: `/b/${communityId}/infracciones/${infractionId}`,
        tag: `acta-${infractionId}`,
        topic: 'infractions',
      });
      return withSuggestion(await scheduleIn(tx, communityId), [await infractionView(tx, infractionId)])[0];
    });
  }
}

/** Quien ve todo el barrio ve cualquier acta; un vecino, solo las de las UF donde es residente. */
async function requireVisible(tx: Tx, user: AuthUser, granted: Set<Action>, infractionId: string) {
  const { rows } = await tx.query<{ lotId: string }>('select lot_id as "lotId" from infractions where id = $1', [
    infractionId,
  ]);
  const link =
    rows[0] && granted.has('infractions.view_own_lot') ? await residentLink(tx, user.id, rows[0].lotId) : null;
  if (!rows[0] || (!granted.has('infractions.view_all') && !link)) {
    throw new NotFoundException('Esa infracción no existe en este barrio.');
  }
  return link;
}

async function stateOf(tx: Tx, infractionId: string) {
  const { rows } = await tx.query<{ appealed: boolean; decided: boolean }>(
    `select exists (select 1 from infraction_appeals where infraction_id = $1) as appealed,
            exists (select 1 from infraction_decisions where infraction_id = $1) as decided`,
    [infractionId],
  );
  return rows[0];
}

async function scheduleIn(tx: Tx, communityId: string) {
  const { rows } = await tx.query<{ settings: unknown }>('select settings from communities where id = $1', [communityId]);
  return fineScheduleOf(rows[0]?.settings);
}

type InfractionRow = Record<string, unknown> & { category: InfractionCategory; priorCount: number };

/** Para la administración: la multa que sugiere el reglamento, según la reincidencia. */
function withSuggestion(schedule: FineSchedule, rows: InfractionRow[]) {
  return rows.map((row) => ({ ...row, suggestedFine: suggestedFine(schedule, row.category, row.priorCount) }));
}

/** El vecino ve su acta sin la cuenta de reincidencia ni la multa sugerida. */
function forResident(row: InfractionRow) {
  const { priorCount: _p, suggestedFine: _s, ...rest } = row as InfractionRow & { suggestedFine?: unknown };
  return rest;
}

async function infractionView(tx: Tx, id: string): Promise<InfractionRow> {
  const { rows } = await tx.query<InfractionRow>(`${INFRACTION_SELECT} where i.id = $1`, [id]);
  return rows[0];
}
