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
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { TODAY, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { toCsv } from '../reports/csv';

const MAX_AMOUNT = 100_000_000;
const isoDate = (message: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, message);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Ese mes no es válido.');
const amount = z.number().min(0, 'El monto no puede ser negativo.').max(MAX_AMOUNT);

const planPriceSchema = z.object({ pricePerUnit: amount, setupFee: amount }).strict();

const subscriptionSchema = z.union([
  z
    .object({
      plan: z.string().regex(/^[a-z]+$/),
      billTo: z.enum(['community', 'organization']),
      startsOn: isoDate('Esa fecha de comienzo no es válida.'),
    })
    .strict(),
  z.object({ plan: z.null(), endsOn: isoDate('Esa fecha de fin no es válida.') }).strict(),
]);

const runSchema = z.object({ period: month }).strict();
const periodQuery = z.object({ period: month }).strict();

const paymentSchema = z
  .object({ paidOn: isoDate('Esa fecha de pago no es válida.'), reference: optionalText(120) })
  .strict();

const voidSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500)
      .default('')
      .refine((v) => v !== '', 'Escribí el motivo.'),
  })
  .strict();

const round = (n: number) => Math.round(n * 100) / 100;

const PLAN_SELECT = `select code, name, price_per_unit::float8 as "pricePerUnit", setup_fee::float8 as "setupFee",
                            updated_at as "updatedAt"
                       from billing_plans`;

const INVOICE_SELECT = `
  select i.id, i.community_id as "communityId", to_char(i.period, 'YYYY-MM') as period, i.bill_to as "billTo",
         i.customer_name as "customerName", i.community_name as "communityName", i.plan_name as "planName",
         i.units, i.unit_price::float8 as "unitPrice", i.setup_fee::float8 as "setupFee", i.total::float8 as total,
         case when v.invoice_id is not null then 'void' when p.invoice_id is not null then 'paid' else 'pending' end
           as status,
         to_char(p.paid_on, 'YYYY-MM-DD') as "paidOn", p.reference as "paymentReference", v.reason as "voidReason",
         i.created_at as "createdAt"
    from billing_invoices i
    left join billing_payments p on p.invoice_id = i.id
    left join billing_voids v on v.invoice_id = i.id`;

interface InvoiceRow {
  id: string;
  communityId: string;
  period: string;
  customerName: string;
  communityName: string;
  planName: string;
  units: number;
  unitPrice: number;
  setupFee: number;
  total: number;
  status: 'pending' | 'paid' | 'void';
}

const STATUS_LABEL: Record<InvoiceRow['status'], string> = {
  pending: 'Pendiente',
  paid: 'Pagada',
  void: 'Anulada',
};

/**
 * Consola de facturación de SurPass: los planes, el abono de cada barrio y las facturas de cada
 * mes. Es de la plataforma: solo el super admin la ve.
 */
@Controller('platform/billing')
export class BillingController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** UF con alguien vigente en el padrón: lo que se cobra. */
  private activeUnits(communityId: string): Promise<number> {
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ count: number }>(
        `select count(*)::int as count from lots l
          where exists (select 1 from lot_links k where k.lot_id = l.id and ${linkIsCurrent('k')})`,
      );
      return rows[0].count;
    });
  }

  @Get('plans')
  async plans(@CurrentUser() user: AuthUser) {
    this.access.assertPlatform(user, 'platform.manage');
    return (await this.db.query(`${PLAN_SELECT} order by position`)).rows;
  }

  @Put('plans/:code')
  async setPrice(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() body: unknown) {
    this.access.assertPlatform(user, 'platform.manage');
    const input = parseBody(planPriceSchema, body);
    const pricePerUnit = round(input.pricePerUnit);
    const setupFee = round(input.setupFee);
    return this.db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        `update billing_plans set price_per_unit = $2, setup_fee = $3, updated_by = $4, updated_at = now()
          where code = $1`,
        [code, pricePerUnit, setupFee, user.id],
      );
      if (!rowCount) throw new NotFoundException('Ese plan no existe.');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'billing.plan_price',
        entity: 'billing_plan',
        entityId: code,
        detail: { plan: code, pricePerUnit, setupFee },
      });
      return (await tx.query(`${PLAN_SELECT} where code = $1`, [code])).rows[0];
    });
  }

  /** Cada barrio con su organización, sus UF activas y su abono, si tiene. */
  @Get('subscriptions')
  async subscriptions(@CurrentUser() user: AuthUser) {
    this.access.assertPlatform(user, 'platform.manage');
    const { rows } = await this.db.query<{ communityId: string }>(
      `select c.id as "communityId", c.name as "communityName", o.name as "organizationName",
              s.plan_code as plan, s.bill_to as "billTo", to_char(s.starts_on, 'YYYY-MM-DD') as "startsOn",
              to_char(s.ends_on, 'YYYY-MM-DD') as "endsOn"
         from communities c
         left join organizations o on o.id = c.organization_id
         left join billing_subscriptions s on s.community_id = c.id
        order by c.name, c.id`,
    );
    const list = [];
    for (const row of rows) list.push({ ...row, activeUnits: await this.activeUnits(row.communityId) });
    return list;
  }

  @Put('subscriptions/:communityId')
  async subscribe(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    this.access.assertPlatform(user, 'platform.manage');
    const input = parseBody(subscriptionSchema, body);
    return this.db.transaction(async (tx) => {
      const { rows: found } = await tx.query<{ organization_id: string | null }>(
        'select organization_id from communities where id = $1',
        [communityId],
      );
      if (!found[0]) throw new NotFoundException('Ese barrio no existe.');
      if (input.plan === null) {
        const { rows } = await tx.query<{ ok: boolean }>(
          'select $2::date >= starts_on as ok from billing_subscriptions where community_id = $1',
          [communityId, input.endsOn],
        );
        if (!rows[0]) throw new NotFoundException('Ese barrio no tiene abono.');
        if (!rows[0].ok) throw new BadRequestException('El abono no puede terminar antes de empezar.');
        await tx.query(
          'update billing_subscriptions set ends_on = $2, updated_by = $3, updated_at = now() where community_id = $1',
          [communityId, input.endsOn, user.id],
        );
      } else {
        const plan = await tx.query('select 1 from billing_plans where code = $1', [input.plan]);
        if (!plan.rows[0]) throw new NotFoundException('Ese plan no existe.');
        if (input.billTo === 'organization' && !found[0].organization_id) {
          throw new BadRequestException('Ese barrio no tiene organización: facturale al barrio.');
        }
        await tx.query(
          `insert into billing_subscriptions (community_id, plan_code, bill_to, starts_on, updated_by)
           values ($1, $2, $3, $4, $5)
           on conflict (community_id) do update
              set plan_code = excluded.plan_code, bill_to = excluded.bill_to, starts_on = excluded.starts_on,
                  ends_on = null, updated_by = excluded.updated_by, updated_at = now()`,
          [communityId, input.plan, input.billTo, input.startsOn, user.id],
        );
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'billing.subscription',
        entity: 'community',
        entityId: communityId,
        detail: input.plan === null ? { endsOn: input.endsOn } : { ...input },
      });
      const { rows } = await tx.query(
        `select community_id as "communityId", plan_code as plan, bill_to as "billTo",
                to_char(starts_on, 'YYYY-MM-DD') as "startsOn", to_char(ends_on, 'YYYY-MM-DD') as "endsOn"
           from billing_subscriptions where community_id = $1`,
        [communityId],
      );
      return rows[0];
    });
  }

  /**
   * Factura un mes a cada barrio con abono en ese mes que todavía no tenga factura vigente. Se
   * puede repetir sin duplicar: sirve para sumar un barrio nuevo o rehacer una factura anulada.
   */
  @Post('runs')
  @HttpCode(201)
  async run(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    this.access.assertPlatform(user, 'platform.manage');
    const { period: text } = parseBody(runSchema, body);
    const period = `${text}-01`;
    return this.db.transaction(async (tx) => {
      await lock(tx, `billing-run:${period}`);
      const { rows: when } = await tx.query<{ allowed: boolean }>(
        `select $1::date <= (date_trunc('month', ${TODAY}) + interval '1 month')::date as allowed`,
        [period],
      );
      if (!when[0].allowed) throw new ConflictException('Ese mes todavía no se puede facturar.');
      const { rows: due } = await tx.query<{
        communityId: string;
        communityName: string;
        organizationId: string | null;
        organizationName: string | null;
        billTo: 'community' | 'organization';
        planCode: string;
        planName: string;
        pricePerUnit: number;
        setupFee: number;
        firstInvoice: boolean;
      }>(
        `select s.community_id as "communityId", c.name as "communityName", c.organization_id as "organizationId",
                o.name as "organizationName", s.bill_to as "billTo", p.code as "planCode", p.name as "planName",
                p.price_per_unit::float8 as "pricePerUnit", p.setup_fee::float8 as "setupFee",
                not exists (select 1 from billing_invoices i
                             where i.community_id = s.community_id
                               and not exists (select 1 from billing_voids v where v.invoice_id = i.id))
                  as "firstInvoice"
           from billing_subscriptions s
           join communities c on c.id = s.community_id
           left join organizations o on o.id = c.organization_id
           join billing_plans p on p.code = s.plan_code
          where s.starts_on < ($1::date + interval '1 month')
            and (s.ends_on is null or s.ends_on >= $1::date)
            and not exists (select 1 from billing_invoices i
                             where i.community_id = s.community_id and i.period = $1
                               and not exists (select 1 from billing_voids v where v.invoice_id = i.id))
          order by c.name`,
        [period],
      );
      let total = 0;
      for (const sub of due) {
        const units = await this.activeUnits(sub.communityId);
        const setupFee = sub.firstInvoice ? sub.setupFee : 0;
        const amountDue = round(units * sub.pricePerUnit + setupFee);
        total = round(total + amountDue);
        const toOrganization = sub.billTo === 'organization' && sub.organizationName !== null;
        await tx.query(
          `insert into billing_invoices (period, community_id, organization_id, bill_to, customer_name, community_name,
                                         plan_code, plan_name, units, unit_price, setup_fee, total, issued_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            period,
            sub.communityId,
            toOrganization ? sub.organizationId : null,
            toOrganization ? 'organization' : 'community',
            toOrganization ? sub.organizationName : sub.communityName,
            sub.communityName,
            sub.planCode,
            sub.planName,
            units,
            sub.pricePerUnit,
            setupFee,
            amountDue,
            user.id,
          ],
        );
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'billing.run',
        entity: 'billing_run',
        entityId: text,
        detail: { period: text, created: due.length, total },
      });
      return { period: text, created: due.length, total };
    });
  }

  @Get('invoices')
  async invoices(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    this.access.assertPlatform(user, 'platform.manage');
    const { period } = parseBody(periodQuery, query);
    return this.list(this.db, `${period}-01`);
  }

  private async list(tx: Pick<Tx, 'query'>, period: string): Promise<InvoiceRow[]> {
    const { rows } = await tx.query<InvoiceRow>(
      `${INVOICE_SELECT} where i.period = $1 order by i.customer_name, i.community_name, i.created_at`,
      [period],
    );
    return rows;
  }

  @Get('invoices/sheet')
  @Header('Cache-Control', 'private, no-store')
  async sheet(@CurrentUser() user: AuthUser, @Query() query: unknown): Promise<StreamableFile> {
    this.access.assertPlatform(user, 'platform.manage');
    const { period } = parseBody(periodQuery, query);
    const list = await this.db.transaction(async (tx) => {
      const found = await this.list(tx, `${period}-01`);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'billing.download',
        entity: 'report',
        detail: { report: 'billing', period, rows: found.length },
      });
      return found;
    });
    const money = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return new StreamableFile(
      toCsv(
        ['Cliente', 'Barrio', 'Plan', 'UF', 'Precio por UF', 'Puesta en marcha', 'Total', 'Estado'],
        list.map((i) => [
          i.customerName,
          i.communityName,
          i.planName,
          String(i.units),
          money(i.unitPrice),
          money(i.setupFee),
          money(i.total),
          STATUS_LABEL[i.status],
        ]),
      ),
      { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="facturacion_${period}.csv"` },
    );
  }

  @Post('invoices/:invoiceId/payment')
  @HttpCode(201)
  async pay(
    @CurrentUser() user: AuthUser,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: unknown,
  ) {
    this.access.assertPlatform(user, 'platform.manage');
    const input = parseBody(paymentSchema, body);
    return this.db.transaction(async (tx) => {
      const invoice = await this.lockedInvoice(tx, invoiceId);
      if (invoice.status === 'void') throw new ConflictException('Esa factura está anulada.');
      if (invoice.status === 'paid') throw new ConflictException('Esa factura ya está pagada.');
      const { rows: when } = await tx.query<{ future: boolean }>(`select $1::date > ${TODAY} as future`, [
        input.paidOn,
      ]);
      if (when[0].future) throw new BadRequestException('La fecha del pago no puede ser futura.');
      await tx.query(
        'insert into billing_payments (invoice_id, paid_on, reference, recorded_by) values ($1, $2, $3, $4)',
        [invoiceId, input.paidOn, input.reference, user.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'billing.payment',
        entity: 'billing_invoice',
        entityId: invoiceId,
        detail: { invoiceId, paidOn: input.paidOn, total: invoice.total },
      });
      return (await tx.query(`${INVOICE_SELECT} where i.id = $1`, [invoiceId])).rows[0];
    });
  }

  @Post('invoices/:invoiceId/void')
  @HttpCode(201)
  async void(
    @CurrentUser() user: AuthUser,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: unknown,
  ) {
    this.access.assertPlatform(user, 'platform.manage');
    const { reason } = parseBody(voidSchema, body);
    return this.db.transaction(async (tx) => {
      const invoice = await this.lockedInvoice(tx, invoiceId);
      if (invoice.status === 'void') throw new ConflictException('Esa factura ya está anulada.');
      if (invoice.status === 'paid') throw new ConflictException('Una factura pagada no se anula.');
      await tx.query('insert into billing_voids (invoice_id, reason, voided_by) values ($1, $2, $3)', [
        invoiceId,
        reason,
        user.id,
      ]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'billing.void',
        entity: 'billing_invoice',
        entityId: invoiceId,
        detail: { invoiceId, reason },
      });
      return (await tx.query(`${INVOICE_SELECT} where i.id = $1`, [invoiceId])).rows[0];
    });
  }

  private async lockedInvoice(tx: Tx, invoiceId: string): Promise<InvoiceRow> {
    await lock(tx, `billing-invoice:${invoiceId}`);
    const { rows } = await tx.query<InvoiceRow>(`${INVOICE_SELECT} where i.id = $1`, [invoiceId]);
    if (!rows[0]) throw new NotFoundException('Esa factura no existe.');
    return rows[0];
  }
}
