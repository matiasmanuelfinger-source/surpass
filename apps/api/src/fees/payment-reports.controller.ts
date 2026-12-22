import { PushService } from '../push/push.service';
import { moneyText, residentUsers } from '../push/recipients';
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
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { LOT_RETIRED, RESIDENT_KINDS, TODAY, linkIsCurrent } from '../guard/guard-data';
import { attachmentName, parseDocument } from '../insurance/insurance-documents.controller';
import { PAYMENT_METHODS } from './fees.controller';

const reportSchema = z
  .object({
    lotId: z.string().uuid(),
    amount: z.number().positive('El monto tiene que ser mayor que cero.').max(100_000_000),
    paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Esa fecha de pago no es válida.'),
    method: z.enum(PAYMENT_METHODS),
    reference: optionalText(120),
    note: optionalText(500),
    file: z.string({ message: 'Adjuntá el comprobante.' }).min(1, 'Adjuntá el comprobante.').max(3_000_000),
    fileName: optionalText(200),
  })
  .strict();

const rejectSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500)
      .default('')
      .refine((v) => v !== '', 'Escribí el motivo.'),
  })
  .strict();

const listSchema = z.object({ state: z.enum(['pending', 'accepted', 'rejected']).optional() }).strict();

const REPORT_SELECT = `
  select r.id, r.lot_id as "lotId", l.code as "lotCode", r.amount::float8 as amount,
         to_char(r.paid_on, 'YYYY-MM-DD') as "paidOn", r.method, r.reference, r.note,
         r.reported_by_name as "reportedByName", r.file_name as "fileName", r.content_type as "contentType",
         r.created_at as "createdAt", coalesce(v.decision, 'pending') as state, v.reason,
         v.reviewed_by_name as "reviewedByName", v.reviewed_at as "reviewedAt"
    from payment_reports r
    join lots l on l.id = r.lot_id
    left join payment_report_reviews v on v.report_id = r.id`;

const ALREADY_REVIEWED = 'Ese pago informado ya se revisó.';

interface ReportRow {
  id: string;
  lotId: string;
  amount: number;
  paidOn: string;
  method: string;
  reference: string | null;
  state: 'pending' | 'accepted' | 'rejected';
}

/**
 * Pago informado: el residente vigente informa una transferencia o un depósito con el
 * comprobante; la administración lo acepta (y recién ahí se anota en la cuenta de la UF) o lo
 * rechaza con motivo, una sola vez. Nada se edita ni se borra.
 */
@Controller('communities/:communityId/fees/payment-reports')
export class PaymentReportsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post()
  @HttpCode(201)
  async report(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    const input = parseBody(reportSchema, body);
    const file = parseDocument(input.file);
    const amount = Math.round(input.amount * 100) / 100;
    return this.db.withCommunity(communityId, async (tx) => {
      const link = await residentLink(tx, user.id, input.lotId);
      if (!link) throw new ForbiddenException('Solo podés informar pagos de tu UF.');
      const { rows: when } = await tx.query<{ future: boolean }>(`select $1::date > ${TODAY} as future`, [input.paidOn]);
      if (when[0].future) throw new BadRequestException('La fecha del pago no puede ser futura.');
      const { rows } = await tx.query<{ id: string }>(
        `insert into payment_reports (community_id, lot_id, person_id, reported_by, reported_by_name, amount, paid_on, method,
                                      reference, note, file_name, content_type, content)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [
          communityId,
          input.lotId,
          link.personId,
          user.id,
          link.fullName,
          amount,
          input.paidOn,
          input.method,
          input.reference,
          input.note,
          input.fileName,
          file.contentType,
          file.bytes,
        ],
      );
      const reportId = rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.payment_report',
        entity: 'payment_report',
        entityId: reportId,
        detail: { reportId, lotId: input.lotId, amount },
      });
      return reportById(tx, reportId);
    });
  }

  /** Los que informó para las UF donde hoy es residente vigente, con su estado. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'fees.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${REPORT_SELECT}
          where r.lot_id in (select k.lot_id from persons p join lot_links k on k.person_id = p.id
                              where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
          order by r.created_at desc limit 100`,
        [user.id, RESIDENT_KINDS],
      );
      return rows;
    });
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    await this.access.assert(user, 'fees.manage', communityId);
    const { state } = parseBody(listSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `select * from (${REPORT_SELECT}) x where $1::text is null or x.state = $1
          order by (x.state = 'pending') desc, x."createdAt" desc limit 500`,
        [state ?? null],
      );
      return rows;
    });
  }

  /** El comprobante: lo ven la administración y los residentes vigentes de la UF. */
  @Get(':reportId/file')
  @Header('Cache-Control', 'private, no-store')
  async file(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(user, ['fees.manage', 'fees.view_own_lot'], communityId);
    const found = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ lotId: string; contentType: string; content: Buffer; fileName: string | null }>(
        `select lot_id as "lotId", content_type as "contentType", content, file_name as "fileName"
           from payment_reports where id = $1`,
        [reportId],
      );
      const row = rows[0];
      if (!row) return null;
      if (granted.has('fees.manage') || (await residentLink(tx, user.id, row.lotId)) !== null) return row;
      return null;
    });
    if (!found) throw new NotFoundException('Ese pago informado no existe.');
    const fallback = found.contentType === 'application/pdf' ? 'comprobante.pdf' : 'comprobante.jpg';
    return new StreamableFile(found.content, {
      type: found.contentType,
      disposition: `inline; filename="${attachmentName(found.fileName, fallback)}"`,
    });
  }

  @Post(':reportId/accept')
  @HttpCode(201)
  async accept(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    await this.access.assert(user, 'fees.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const report = await pendingReport(tx, reportId);
      const lot = await tx.query<{ retired: boolean }>('select retired_at is not null as retired from lots where id = $1', [
        report.lotId,
      ]);
      if (lot.rows[0].retired) throw new ConflictException(LOT_RETIRED);
      const { rows } = await tx.query<{ id: string }>(
        `insert into ledger_entries (community_id, lot_id, kind, amount, concept, method, reference, paid_on, created_by, created_by_name)
         values ($1, $2, 'payment', $3, 'Pago informado', $4, $5, $6, $7, $8) returning id`,
        [communityId, report.lotId, -report.amount, report.method, report.reference, report.paidOn, user.id, user.fullName],
      );
      const entryId = rows[0].id;
      await review(tx, communityId, reportId, user, 'accepted', null, entryId);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.payment_report_accept',
        entity: 'payment_report',
        entityId: reportId,
        detail: { reportId, entryId, lotId: report.lotId, amount: report.amount },
      });
      await this.tellReporter(tx, communityId, report.lotId, reportId, 'Aceptaron tu pago informado', `Ya figura en la cuenta de la UF: ${moneyText(report.amount)}.`);
      return reportById(tx, reportId);
    });
  }

  /** Avisa a quien informó el pago, si sigue siendo residente de la UF. */
  private async tellReporter(tx: Tx, communityId: string, lotId: string, reportId: string, title: string, body: string) {
    const { rows } = await tx.query<{ by: string }>('select reported_by as by from payment_reports where id = $1', [reportId]);
    const residents = await residentUsers(tx, communityId, [lotId]);
    this.push.notifyAfter(tx, residents.includes(rows[0].by) ? [rows[0].by] : [], {
      title,
      body,
      url: `/b/${communityId}/expensas`,
      tag: `pago-informado-${reportId}`,
      topic: 'fees',
    });
  }

  @Post(':reportId/reject')
  @HttpCode(201)
  async reject(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'fees.manage', communityId);
    const { reason } = parseBody(rejectSchema, body ?? {});
    return this.db.withCommunity(communityId, async (tx) => {
      const report = await pendingReport(tx, reportId);
      await review(tx, communityId, reportId, user, 'rejected', reason, null);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'fee.payment_report_reject',
        entity: 'payment_report',
        entityId: reportId,
        detail: { reportId, lotId: report.lotId, amount: report.amount },
      });
      await this.tellReporter(tx, communityId, report.lotId, reportId, 'Rechazaron tu pago informado', `${moneyText(report.amount)}. Motivo: ${reason}`);
      return reportById(tx, reportId);
    });
  }
}

async function reportById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${REPORT_SELECT} where r.id = $1`, [id]);
  return rows[0];
}

/** El informe, todavía sin revisar. Dos revisiones a la vez las frena la base (una por informe). */
async function pendingReport(tx: Tx, id: string): Promise<ReportRow> {
  const { rows } = await tx.query<ReportRow>(`${REPORT_SELECT} where r.id = $1`, [id]);
  const report = rows[0];
  if (!report) throw new NotFoundException('Ese pago informado no existe.');
  if (report.state !== 'pending') throw new ConflictException(ALREADY_REVIEWED);
  return report;
}

async function review(
  tx: Tx,
  communityId: string,
  reportId: string,
  user: AuthUser,
  decision: 'accepted' | 'rejected',
  reason: string | null,
  entryId: string | null,
): Promise<void> {
  try {
    await tx.query(
      `insert into payment_report_reviews (community_id, report_id, decision, reason, ledger_entry_id, reviewed_by, reviewed_by_name)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [communityId, reportId, decision, reason, entryId, user.id, user.fullName],
    );
  } catch (err) {
    if (pgErrorCode(err) === '23505') throw new ConflictException(ALREADY_REVIEWED);
    throw err;
  }
}
