import { PushService } from '../push/push.service';
import { dayText, residentUsers } from '../push/recipients';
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
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { LOT_RETIRED, RESIDENT_KINDS, TIME_ZONE, TODAY, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { toCsv } from '../reports/csv';

export const PAYMENT_METHODS = ['transfer', 'cash', 'check', 'other'] as const;
const MAX_AMOUNT = 100_000_000;

const isoDate = (message: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, message);
const money = z.number().positive('El monto tiene que ser mayor que cero.').max(MAX_AMOUNT);

/** Tope del interés por mora de un mes, en porcentaje sobre lo vencido. */
export const MAX_LATE_INTEREST_PERCENT = 20;
/** Tope del interés diario, en % por día de atraso. */
export const MAX_DAILY_INTEREST_PERCENT = 1;

const periodSchema = z
  .object({
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Ese mes no es válido.'),
    dueDate: isoDate('Esa fecha de vencimiento no es válida.'),
    // El monto de cada UF, o el total del mes para repartir según el coeficiente de cada una.
    items: z
      .array(z.object({ lotId: z.string().uuid(), amount: money }).strict())
      .min(1, 'Cargá el monto de al menos una UF.')
      .max(5000)
      .refine((list) => new Set(list.map((i) => i.lotId)).size === list.length, 'Una UF figura dos veces.')
      .optional(),
    total: money.optional(),
    lateInterestPercent: z.number().min(0).max(MAX_LATE_INTEREST_PERCENT).optional(),
    // De una vez sobre lo vencido (de fábrica) o por cada día de atraso.
    lateInterestMode: z.enum(['monthly', 'daily']).default('monthly'),
  })
  .strict()
  .refine((v) => v.lateInterestMode !== 'daily' || (v.lateInterestPercent ?? 0) <= MAX_DAILY_INTEREST_PERCENT, {
    path: ['lateInterestPercent'],
    message: `Por día, el interés puede ser hasta ${MAX_DAILY_INTEREST_PERCENT} %.`,
  })
  .refine((v) => !(v.items && v.total !== undefined), {
    path: ['total'],
    message: 'Cargá el monto de cada UF o el total a repartir, no los dos.',
  })
  .refine((v) => v.items || v.total !== undefined, {
    path: ['items'],
    message: 'Cargá el monto de cada UF o el total a repartir.',
  });

const sharesSchema = z
  .object({
    shares: z
      .array(z.object({ lotId: z.string().uuid(), share: z.number().min(0).max(100).nullable() }).strict())
      .min(1)
      .max(5000)
      .refine((list) => new Set(list.map((i) => i.lotId)).size === list.length, 'Una UF figura dos veces.'),
  })
  .strict();

const paymentSchema = z
  .object({
    lotId: z.string().uuid(),
    amount: money,
    method: z.enum(PAYMENT_METHODS),
    reference: optionalText(120),
    paidOn: isoDate('Esa fecha de pago no es válida.'),
  })
  .strict();

const reverseSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500)
      .default('')
      .refine((v) => v !== '', 'Escribí el motivo.'),
  })
  .strict();

const ENTRY_SELECT = `
  select e.id, e.lot_id as "lotId", e.kind, e.amount::float8 as amount, e.concept,
         to_char(e.due_date, 'YYYY-MM-DD') as "dueDate", e.method, e.reference,
         to_char(e.paid_on, 'YYYY-MM-DD') as "paidOn", e.reverses_id as reverses, e.reason,
         e.infraction_id as "infractionId", e.booking_id as "bookingId", e.created_by_name as "createdByName", e.created_at as "createdAt",
         r.id as "reversedBy", (r.id is not null and r.amount + e.amount <> 0) as "partlyReversed",
         coalesce((select sum(f.amount) from ledger_entries f where f.refund_of = e.id), 0)::float8 as refunded
    from ledger_entries e
    left join ledger_entries r on r.reverses_id = e.id`;

const round = (amount: number) => Math.round(amount * 100) / 100;
const monthText = (period: string) => `${period.slice(5, 7)}/${period.slice(0, 4)}`;

/**
 * Expensas: la cuenta corriente de cada UF. La administración y su personal liquidan el mes,
 * registran pagos y anulan con motivo; los residentes ven la cuenta de su UF.
 */
@Controller('communities/:communityId/fees')
export class FeesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post('periods')
  @HttpCode(201)
  async issue(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'fees.manage', communityId);
    const input = parseBody(periodSchema, body);
    const period = `${input.period}-01`;
    if (Number.isNaN(Date.parse(input.dueDate))) {
      throw new BadRequestException('Esa fecha de vencimiento no es válida.');
    }
    return this.db.withCommunity(communityId, async (tx) => {
      await lock(tx, `fee-period:${communityId}:${period}`);
      const exists = await tx.query('select 1 from fee_periods where period = $1', [period]);
      if (exists.rows[0]) throw new ConflictException('Ese mes ya está liquidado.');
      const items = input.items ?? (await splitByShare(tx, input.total as number));
      const ids = items.map((i) => i.lotId);
      const { rows: found } = await tx.query<{ count: number; retired: number }>(
        'select count(*)::int as count, count(retired_at)::int as retired from lots where id = any($1::uuid[])',
        [ids],
      );
      if (found[0].count !== ids.length) throw new NotFoundException('Esa UF no existe en este barrio.');
      if (found[0].retired > 0) throw new ConflictException(LOT_RETIRED);
      const { rows } = await tx.query<{ id: string }>(
        `insert into fee_periods (community_id, period, due_date, issued_by, issued_by_name)
         values ($1, $2, $3, $4, $5) returning id`,
        [communityId, period, input.dueDate, user.id, user.fullName],
      );
      const periodId = rows[0].id;
      await tx.query(
        `insert into ledger_entries (community_id, lot_id, kind, amount, concept, period_id, due_date, created_by, created_by_name)
         select $1, i.lot_id, 'fee', i.amount, $2, $3, $4, $5, $6
           from unnest($7::uuid[], $8::numeric[]) as i (lot_id, amount)`,
        [
          communityId,
          `Expensas ${monthText(input.period)}`,
          periodId,
          input.dueDate,
          user.id,
          user.fullName,
          ids,
          items.map((i) => round(i.amount)),
        ],
      );
      const total = round(items.reduce((sum, i) => sum + round(i.amount), 0));
      const interest = input.lateInterestPercent
        ? input.lateInterestMode === 'daily'
          ? await chargeDailyInterest(tx, user, periodId, input.period, input.dueDate, input.lateInterestPercent)
          : await chargeLateInterest(tx, user, periodId, input.period, input.dueDate, input.lateInterestPercent)
        : 0;
      this.push.notifyAfter(tx, await residentUsers(tx, communityId, ids), {
        title: `Expensas ${monthText(input.period)}`,
        body: `Ya está la liquidación del mes. Vence el ${dayText(input.dueDate)}.`,
        url: `/b/${communityId}/expensas`,
        tag: `expensas-${periodId}`,
        topic: 'fees',
      });
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.issue',
        entity: 'fee_period',
        entityId: periodId,
        detail: {
          periodId,
          period: input.period,
          units: ids.length,
          total,
          ...(input.total !== undefined ? { byShare: true } : {}),
          ...(input.lateInterestPercent
            ? { lateInterestPercent: input.lateInterestPercent, lateInterestMode: input.lateInterestMode, interest }
            : {}),
        },
      });
      return { ...(await periods(tx, periodId))[0], interest };
    });
  }

  /** El coeficiente de cada UF, para repartir el total del mes. Nulo: la UF no entra en el reparto. */
  @Post('shares')
  @HttpCode(201)
  async setShares(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'fees.manage', communityId);
    const { shares } = parseBody(sharesSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const ids = shares.map((s) => s.lotId);
      const { rows: found } = await tx.query<{ count: number }>(
        'select count(*)::int as count from lots where id = any($1::uuid[])',
        [ids],
      );
      if (found[0].count !== ids.length) throw new NotFoundException('Esa UF no existe en este barrio.');
      await tx.query(
        `update lots l set fee_share = s.share
           from unnest($1::uuid[], $2::numeric[]) as s (lot_id, share)
          where l.id = s.lot_id`,
        [ids, shares.map((s) => s.share)],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.shares',
        entity: 'community',
        entityId: communityId,
        detail: { units: ids.length },
      });
      return balances(tx);
    });
  }

  @Get('periods')
  async listPeriods(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'fees.manage', communityId);
    return this.db.withCommunity(communityId, (tx) => periods(tx, null));
  }

  /** Cada UF del barrio con su saldo y su último pago. */
  @Get('lots')
  async lots(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'fees.manage', communityId);
    return this.db.withCommunity(communityId, (tx) => balances(tx));
  }

  @Get('lots/:lotId')
  async lot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    const granted = await this.access.assertAny(user, ['fees.manage', 'fees.view_own_lot'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const visible =
        granted.has('fees.manage') ||
        (granted.has('fees.view_own_lot') && (await residentLink(tx, user.id, lotId)) !== null);
      const account = visible ? await accountOf(tx, lotId) : null;
      if (!account) throw new NotFoundException('Esa UF no existe en este barrio.');
      return account;
    });
  }

  /** Las cuentas de las UF donde la persona es residente vigente. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ lotId: string }>(
        `select distinct l.id as "lotId", length(l.code), l.code
           from persons p join lot_links k on k.person_id = p.id join lots l on l.id = k.lot_id
          where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')}
          order by length(l.code), l.code`,
        [user.id, RESIDENT_KINDS],
      );
      const accounts = [];
      for (const row of rows) accounts.push(await accountOf(tx, row.lotId));
      return accounts;
    });
  }

  @Post('payments')
  @HttpCode(201)
  async pay(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'fees.manage', communityId);
    const input = parseBody(paymentSchema, body);
    const amount = round(input.amount);
    return this.db.withCommunity(communityId, async (tx) => {
      const lot = await tx.query<{ retired: boolean }>('select retired_at is not null as retired from lots where id = $1', [
        input.lotId,
      ]);
      if (!lot.rows[0]) throw new NotFoundException('Esa UF no existe en este barrio.');
      if (lot.rows[0].retired) throw new ConflictException(LOT_RETIRED);
      const { rows: when } = await tx.query<{ future: boolean }>(`select $1::date > ${TODAY} as future`, [
        input.paidOn,
      ]);
      if (when[0].future) throw new BadRequestException('La fecha del pago no puede ser futura.');
      const { rows } = await tx.query<{ id: string }>(
        `insert into ledger_entries (community_id, lot_id, kind, amount, concept, method, reference, paid_on, created_by, created_by_name)
         values ($1, $2, 'payment', $3, 'Pago', $4, $5, $6, $7, $8) returning id`,
        [communityId, input.lotId, -amount, input.method, input.reference, input.paidOn, user.id, user.fullName],
      );
      const entryId = rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.payment',
        entity: 'ledger_entry',
        entityId: entryId,
        detail: { entryId, lotId: input.lotId, amount, method: input.method },
      });
      return entryOf(tx, entryId);
    });
  }

  /** Anula un movimiento cargado por error: suma otro con el signo contrario, una sola vez. */
  @Post('entries/:entryId/reverse')
  @HttpCode(201)
  async reverse(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'fees.manage', communityId);
    const { reason } = parseBody(reverseSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await lock(tx, `ledger-entry:${entryId}`);
      const original = await entryOf(tx, entryId);
      if (!original) throw new NotFoundException('Ese movimiento no existe en este barrio.');
      if (original.kind === 'transfer') {
        throw new ConflictException('Un pase de saldo entre UF no se anula.');
      }
      if (original.kind === 'reversal') {
        throw new ConflictException('Una anulación no se anula: cargá el movimiento de nuevo.');
      }
      if (original.kind === 'booking') {
        throw new ConflictException('El cargo de una reserva se anula cancelando la reserva.');
      }
      if (original.kind === 'refund') {
        throw new ConflictException('Una devolución de Mercado Pago no se anula a mano.');
      }
      if (original.reversedBy) throw new ConflictException('Ese movimiento ya está anulado.');
      const { rows: refunded } = await tx.query('select 1 from ledger_entries where refund_of = $1 limit 1', [entryId]);
      if (refunded.length > 0) {
        throw new ConflictException('Ese pago tiene devoluciones de Mercado Pago: no se anula a mano.');
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into ledger_entries (community_id, lot_id, kind, amount, concept, reverses_id, reason, created_by, created_by_name)
         values ($1, $2, 'reversal', $3, $4, $5, $6, $7, $8) returning id`,
        [
          communityId,
          original.lotId,
          -original.amount,
          `Anulación: ${original.concept}`.slice(0, 200),
          entryId,
          reason,
          user.id,
          user.fullName,
        ],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.reverse',
        entity: 'ledger_entry',
        entityId: entryId,
        detail: { entryId, reversalId: rows[0].id, lotId: original.lotId, amount: original.amount, reason },
      });
      return entryOf(tx, rows[0].id);
    });
  }

  @Get('sheet')
  @Header('Cache-Control', 'private, no-store')
  async sheet(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'fees.manage', communityId);
    const list = await this.db.withCommunity(communityId, async (tx) => {
      const found = await balances(tx);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fees.download',
        entity: 'report',
        detail: { report: 'fees', rows: found.length },
      });
      return found;
    });
    const money = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const day = (date: string | null) => (date ? date.split('-').reverse().join('/') : '');
    return new StreamableFile(
      toCsv(
        ['UF', 'Saldo', 'Último pago'],
        list.map((l) => [l.code, money(l.balance), day(l.lastPaymentOn)]),
      ),
      { type: 'text/csv; charset=utf-8', disposition: 'attachment; filename="expensas_saldos.csv"' },
    );
  }
}

interface EntryRow {
  id: string;
  lotId: string;
  kind: 'fee' | 'fine' | 'payment' | 'reversal' | 'interest' | 'transfer' | 'booking' | 'refund';
  amount: number;
  concept: string;
  reversedBy: string | null;
  /** Si la anulación devolvió solo una parte (una reserva cancelada tarde con porcentaje). */
  partlyReversed: boolean;
  /** Lo que Mercado Pago devolvió de este pago (cero si nada). */
  refunded: number;
}

async function entryOf(tx: Tx, id: string): Promise<EntryRow | undefined> {
  const { rows } = await tx.query<EntryRow>(`${ENTRY_SELECT} where e.id = $1`, [id]);
  return rows[0];
}

async function periods(tx: Tx, id: string | null) {
  const { rows } = await tx.query(
    `select p.id, to_char(p.period, 'YYYY-MM') as period, to_char(p.due_date, 'YYYY-MM-DD') as "dueDate",
            p.issued_by_name as "issuedByName", p.created_at as "createdAt",
            count(e.id)::int as units, coalesce(sum(e.amount), 0)::float8 as total
       from fee_periods p left join ledger_entries e on e.period_id = p.id and e.kind = 'fee'
      where $1::uuid is null or p.id = $1
      group by p.id
      order by p.period desc
      limit 120`,
    [id],
  );
  return rows;
}

async function balances(tx: Tx) {
  const { rows } = await tx.query<{
    lotId: string;
    code: string;
    balance: number;
    lastPaymentOn: string | null;
    share: number | null;
  }>(
    `select l.id as "lotId", l.code, coalesce(sum(e.amount), 0)::float8 as balance, l.fee_share::float8 as share,
            to_char(max(e.paid_on) filter (where e.kind = 'payment' and r.id is null), 'YYYY-MM-DD') as "lastPaymentOn"
       from lots l
       left join ledger_entries e on e.lot_id = l.id
       left join ledger_entries r on r.reverses_id = e.id
      where l.retired_at is null
      group by l.id
      order by length(l.code), l.code, l.id`,
  );
  return rows;
}

/** La cuenta de una UF: saldo y movimientos, el más nuevo primero. */
async function accountOf(tx: Tx, lotId: string) {
  const { rows } = await tx.query<{ code: string; balance: number }>(
    `select l.code, coalesce((select sum(amount) from ledger_entries where lot_id = l.id), 0)::float8 as balance
       from lots l where l.id = $1`,
    [lotId],
  );
  if (!rows[0]) return null;
  const { rows: entries } = await tx.query(
    `${ENTRY_SELECT} where e.lot_id = $1 order by e.created_at desc, e.id limit 300`,
    [lotId],
  );
  return { lotId, code: rows[0].code, balance: rows[0].balance, entries };
}

/**
 * Reparte el total del mes entre las UF activas con coeficiente, en proporción a cada uno (los
 * coeficientes no tienen que sumar 100). Lo que sobra o falta por redondear a centavos va a la UF
 * de mayor coeficiente, así la suma da justo el total.
 */
async function splitByShare(tx: Tx, total: number) {
  const { rows } = await tx.query<{ lotId: string; share: number }>(
    `select id as "lotId", fee_share::float8 as share from lots
      where retired_at is null and fee_share > 0
      order by fee_share desc, length(code), code, id`,
  );
  if (rows.length === 0) {
    throw new ConflictException('Cargá el coeficiente de las UF antes de repartir un total.');
  }
  const sum = rows.reduce((acc, r) => acc + r.share, 0);
  const items = rows.map((r) => ({ lotId: r.lotId, amount: round((total * r.share) / sum) }));
  const cents = Math.round((total - items.reduce((acc, i) => acc + i.amount, 0)) * 100);
  items[0].amount = round(items[0].amount + cents / 100);
  return items.filter((i) => i.amount > 0);
}

const pesos = (n: number) =>
  `$ ${n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Interés por mora: a cada UF con deuda vencida le suma ese porcentaje de lo vencido, atado al mes
 * que se liquida. Vencido es el saldo menos las expensas e intereses que todavía no vencieron (y
 * que no se anularon). Devuelve el total cargado.
 */
async function chargeLateInterest(
  tx: Tx,
  user: AuthUser,
  periodId: string,
  period: string,
  dueDate: string,
  percent: number,
): Promise<number> {
  const { rows } = await tx.query<{ lotId: string; overdue: number }>(
    `select l.id as "lotId",
            (coalesce((select sum(e.amount) from ledger_entries e where e.lot_id = l.id), 0)
             - coalesce((select sum(e.amount) from ledger_entries e
                          where e.lot_id = l.id and e.kind in ('fee', 'interest') and e.due_date >= ${TODAY}
                            and not exists (select 1 from ledger_entries r where r.reverses_id = e.id)), 0))::float8
              as overdue
       from lots l
      where l.retired_at is null`,
  );
  let total = 0;
  for (const { lotId, overdue } of rows) {
    const amount = round((overdue * percent) / 100);
    if (overdue <= 0 || amount <= 0) continue;
    const concept = `Interés por mora ${monthText(period)}: ${percent.toLocaleString('es-AR')} % sobre ${pesos(round(overdue))} vencidos`;
    await tx.query(
      `insert into ledger_entries (community_id, lot_id, kind, amount, concept, period_id, due_date, created_by, created_by_name)
       select community_id, $1, 'interest', $2, $3, $4, $5, $6, $7 from fee_periods where id = $4`,
      [lotId, amount, concept, periodId, dueDate, user.id, user.fullName],
    );
    total = round(total + amount);
  }
  return total;
}

/**
 * Interés diario: a cada UF le suma el porcentaje por cada día de atraso de lo que debe vencido.
 * Lo pagado cancela primero lo más viejo; cada cargo que sigue sin pagar suma desde su vencimiento,
 * o desde el último interés que se le cargó a la UF, así los mismos días no se cobran dos veces.
 * Lo que no tiene vencimiento cuenta desde el día en que se cargó. Devuelve el total cargado.
 */
async function chargeDailyInterest(
  tx: Tx,
  user: AuthUser,
  periodId: string,
  period: string,
  dueDate: string,
  percent: number,
): Promise<number> {
  // Cada movimiento con su anulación ya descontada. Lo que suma es deuda; lo que resta, pago.
  const { rows } = await tx.query<{ lotId: string; amount: number; days: number }>(
    `select e.lot_id as "lotId", (e.amount + coalesce(r.amount, 0))::float8 as amount,
            (${TODAY} - greatest(coalesce(e.due_date, (e.created_at at time zone '${TIME_ZONE}')::date),
                                 coalesce(last.at, '-infinity'::date))) as days
       from ledger_entries e
       join lots l on l.id = e.lot_id and l.retired_at is null
       left join ledger_entries r on r.reverses_id = e.id
       left join lateral (select max((i.created_at at time zone '${TIME_ZONE}')::date) as at from ledger_entries i
                           where i.lot_id = e.lot_id and i.kind = 'interest' and i.period_id <> $1) last on true
      where e.kind <> 'reversal' and e.period_id is distinct from $1
      order by e.lot_id, coalesce(e.due_date, (e.created_at at time zone '${TIME_ZONE}')::date), e.created_at`,
    [periodId],
  );
  const byLot = new Map<string, typeof rows>();
  for (const row of rows) byLot.set(row.lotId, [...(byLot.get(row.lotId) ?? []), row]);
  let total = 0;
  for (const [lotId, entries] of byLot) {
    let credit = -entries.filter((e) => e.amount < 0).reduce((sum, e) => sum + e.amount, 0);
    let overdue = 0;
    let amount = 0;
    for (const e of entries) {
      if (e.amount <= 0) continue;
      const covered = Math.min(credit, e.amount);
      credit -= covered;
      const unpaid = e.amount - covered;
      if (unpaid <= 0 || e.days <= 0) continue;
      overdue += unpaid;
      amount += (unpaid * percent * e.days) / 100;
    }
    amount = round(amount);
    if (amount <= 0) continue;
    const concept = `Interés por mora ${monthText(period)}: ${percent.toLocaleString('es-AR')} % por día de atraso sobre ${pesos(round(overdue))} vencidos`;
    await tx.query(
      `insert into ledger_entries (community_id, lot_id, kind, amount, concept, period_id, due_date, created_by, created_by_name)
       select community_id, $1, 'interest', $2, $3, $4, $5, $6, $7 from fee_periods where id = $4`,
      [lotId, amount, concept, periodId, dueDate, user.id, user.fullName],
    );
    total = round(total + amount);
  }
  return total;
}
