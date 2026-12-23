import { Controller, Get, Header, Param, ParseUUIDPipe, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { Action } from '../authz/permissions';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { normalizeDocumentNumber, normalizePlate } from '../registry/normalize';
import { toCsv } from '../reports/csv';
import { csvDate, csvTime } from '../reports/period';
import { INSIDE_SELECT, MOVEMENT_SELECT, REJECTION_SELECT, isEffective, isLatest } from './guard-data';

const VIEW: Action[] = ['movements.view_shift', 'movements.view_all'];
/** Cuántos movimientos y rechazos trae el historial, de los más nuevos. */
const HISTORY_LISTED = 200;

const CATEGORY_LABEL: Record<string, string> = {
  resident: 'Residente',
  employee: 'Empleado',
  provider: 'Proveedor',
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
};

const INSIDE_HEADER = [
  'Fecha',
  'Hora',
  'Tipo',
  'Nombre',
  'Documento',
  'UF',
  'Patente',
  'Vehículo',
  'Acompañantes',
  'Lleva (minutos)',
  'Máximo (minutos)',
  'Pasó su permanencia',
  'Toque de queda',
  'Pasó el toque de queda',
];

interface InsideRow {
  since: Date;
  category: string;
  fullName: string;
  documentNumber: string | null;
  lotCode: string;
  plate: string | null;
  vehicle: string | null;
  companions: number;
  minutesInside: number;
  maxStayMinutes: number | null;
  overdue: boolean;
  curfewAt: Date | null;
  pastCurfew: boolean;
}

const yesNo = (value: boolean) => (value ? 'Sí' : 'No');

const historySchema = z
  .object({
    document: z.string().trim().max(20).optional(),
    plate: z.string().max(12).optional(),
  })
  .strict()
  .transform((q) => ({
    document: q.document ? normalizeDocumentNumber(q.document) : undefined,
    plate: q.plate ? normalizePlate(q.plate) : undefined,
  }))
  .refine((q) => (q.document ? 1 : 0) + (q.plate ? 1 : 0) === 1, {
    message: 'Escribí el documento o la patente, uno de los dos',
  });

/**
 * «Adentro ahora» en planilla y el historial de visitas de una persona (por documento) o de un
 * vehículo (por patente). Lo que se cuenta son los movimientos vigentes: una corrección reemplaza
 * al original y uno anulado no suma.
 */
@Controller('communities/:communityId')
export class InsideHistoryController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** Para una evacuación o un control: lleva datos personales, así que cada descarga se audita. */
  @Get('movements/inside/export')
  @Header('Cache-Control', 'private, no-store')
  async exportInside(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
  ): Promise<StreamableFile> {
    await this.access.assertAny(user, VIEW, communityId);
    const { rows, now } = await this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<InsideRow>(`${INSIDE_SELECT} order by m.occurred_at, m.id`);
      const clock = await tx.query<{ now: Date }>('select now() as now');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'report.export',
        entity: 'report',
        detail: { report: 'inside', rows: found.rows.length },
      });
      return { rows: found.rows, now: clock.rows[0].now };
    });
    const lines = rows.map((row) => [
      csvDate(row.since),
      csvTime(row.since),
      CATEGORY_LABEL[row.category] ?? row.category,
      row.fullName,
      row.documentNumber,
      row.lotCode,
      row.plate,
      row.vehicle,
      row.companions,
      row.minutesInside,
      row.maxStayMinutes,
      yesNo(row.overdue),
      row.curfewAt ? csvTime(row.curfewAt) : null,
      yesNo(row.pastCurfew),
    ]);
    const day = csvDate(now).split('/').reverse().join('-');
    const time = csvTime(now).replace(':', '-');
    return new StreamableFile(toCsv(INSIDE_HEADER, lines), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="adentro_${day}_${time}.csv"`,
    });
  }

  /** Cuántas veces vino, cuándo fue la primera y la última, a qué UF, en qué vehículos y cuántas la rechazaron. */
  @Get('movements/history')
  async history(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { document, plate } = parseBody(historySchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const params = [document ?? plate];
      const matches = document ? 'm.document_number = $1' : 'm.plate = $1';
      const summary = await tx.query<{ entries: number; firstAt: Date | null; lastAt: Date | null }>(
        `select count(*)::int as entries, min(m.occurred_at) as "firstAt", max(m.occurred_at) as "lastAt"
           from movements m where ${matches} and m.direction = 'entry' and ${isEffective('m')}`,
        params,
      );
      const lots = await tx.query<{ lotId: string; lotCode: string; entries: number }>(
        `select l.id as "lotId", l.code as "lotCode", count(*)::int as entries
           from movements m join lots l on l.id = m.lot_id
          where ${matches} and m.direction = 'entry' and ${isEffective('m')}
          group by l.id, l.code order by entries desc, l.code`,
        params,
      );
      const plates = document
        ? (
            await tx.query<{ plate: string }>(
              `select m.plate from movements m
                where m.document_number = $1 and m.plate is not null and ${isEffective('m')}
                group by m.plate order by max(m.occurred_at) desc`,
              params,
            )
          ).rows.map((row) => row.plate)
        : [];
      const movements = await tx.query<{ fullName: string; documentNumber: string | null }>(
        `${MOVEMENT_SELECT} where ${matches} and ${isLatest('m')}
          order by m.occurred_at desc, m.created_at desc limit ${HISTORY_LISTED}`,
        params,
      );
      // Por patente no hay rechazos: la consulta guarda el documento, no el vehículo.
      const rejected = document
        ? (
            await tx.query(
              `${REJECTION_SELECT} where q.outcome = 'rejected' and q.visitor_document = $1
                order by q.created_at desc limit ${HISTORY_LISTED}`,
              params,
            )
          ).rows
        : [];
      const latest = movements.rows[0];
      return {
        ...(document ? { documentNumber: document } : { plate }),
        fullName: latest?.fullName ?? (rejected[0] as { visitorName?: string } | undefined)?.visitorName ?? null,
        entries: summary.rows[0].entries,
        firstAt: summary.rows[0].firstAt,
        lastAt: summary.rows[0].lastAt,
        rejections: rejected.length,
        lots: lots.rows,
        plates,
        movements: movements.rows,
        rejected,
      };
    });
  }
}
