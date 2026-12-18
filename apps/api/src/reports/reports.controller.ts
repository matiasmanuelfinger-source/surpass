import { BadRequestException, Controller, Get, Header, Param, ParseUUIDPipe, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { MOVEMENT_SELECT, TIME_ZONE, TODAY, isLatest } from '../guard/guard-data';
import { normalizeDocumentNumber, normalizePlate } from '../registry/normalize';
import { toCsv } from './csv';

/** Lo que muestra la pantalla. La planilla trae todo el período, hasta `MAX_EXPORTED`. */
const MAX_LISTED = 500;
const MAX_EXPORTED = 10_000;
const DEFAULT_DAYS = 7;
const MAX_SPAN_DAYS = 366;

const CATEGORIES = ['resident', 'employee', 'provider', 'visit', 'delivery', 'service'] as const;
const CATEGORY_LABEL: Record<string, string> = {
  resident: 'Residente',
  employee: 'Empleado',
  provider: 'Proveedor',
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
};

const isDay = (value: string) => {
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD').refine(isDay, 'Esa fecha no existe');
/** Un filtro que llega vacío es un filtro sin usar. */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema.optional());

const filterSchema = z
  .object({
    from: optional(day),
    to: optional(day),
    lot: optional(z.string().trim().max(30)),
    person: optional(z.string().trim().min(2, 'Escribí al menos 2 letras o el documento').max(120)),
    plate: optional(z.string().transform(normalizePlate).pipe(z.string().min(3, 'Escribí al menos 3 caracteres de la patente').max(8))),
    guardId: optional(z.string().uuid('Guardia inválido')),
    direction: optional(z.enum(['entry', 'exit'])),
    category: optional(z.enum(CATEGORIES)),
  })
  .strict()
  .refine((q) => (q.from === undefined) === (q.to === undefined), { path: ['to'], message: 'Indicá desde y hasta' })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, { path: ['to'], message: 'El período está al revés' })
  .refine(
    (q) => q.from === undefined || q.to === undefined || (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= MAX_SPAN_DAYS,
    { path: ['to'], message: 'El período puede abarcar hasta un año' },
  );
type Filters = z.output<typeof filterSchema>;

interface MovementRow {
  occurredAt: Date;
  direction: 'entry' | 'exit';
  category: string;
  fullName: string;
  documentNumber: string | null;
  lotCode: string;
  plate: string | null;
  companions: number;
  notes: string | null;
  basis: string | null;
  approvedBy: string | null;
  approvalChannel: string | null;
  invitedBy: string | null;
  guardName: string;
  guardPostName: string;
  gateName: string;
  correction: unknown;
  voided: boolean;
}

const dateFormat = new Intl.DateTimeFormat('es-AR', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('es-AR', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const part = (format: Intl.DateTimeFormat, at: Date, type: string) => format.formatToParts(at).find((p) => p.type === type)?.value ?? '';

/** Por qué se permitió el ingreso, dicho como en la pantalla de movimientos. */
function reason(row: MovementRow): string {
  if (row.direction === 'exit') return '';
  if (row.basis === 'registry') return 'Figura en el padrón';
  if (row.basis === 'authorization') return `Invitación de ${row.invitedBy}`;
  if (row.basis === 'event') return `Evento de ${row.invitedBy}`;
  if (row.basis === 'work') return 'Obra de la UF';
  if (row.basis === 'offline') return 'Sin conexión, sin verificar';
  if (row.basis === 'consultation') return `Autorizó ${row.approvedBy}${row.approvalChannel === 'portal' ? ' desde el portal' : ' por teléfono'}`;
  return 'Autorizó un supervisor de la guardia';
}

const HEADER = [
  'Fecha',
  'Hora',
  'Sentido',
  'Tipo',
  'Nombre',
  'Documento',
  'UF',
  'Patente',
  'Acompañantes',
  'Motivo del ingreso',
  'Guardia',
  'Puesto',
  'Acceso',
  'Estado',
  'Observaciones',
];

const toLine = (row: MovementRow) => [
  `${part(dateFormat, row.occurredAt, 'day')}/${part(dateFormat, row.occurredAt, 'month')}/${part(dateFormat, row.occurredAt, 'year')}`,
  `${part(timeFormat, row.occurredAt, 'hour')}:${part(timeFormat, row.occurredAt, 'minute')}`,
  row.direction === 'entry' ? 'Ingreso' : 'Egreso',
  CATEGORY_LABEL[row.category] ?? row.category,
  row.fullName,
  row.documentNumber,
  row.lotCode,
  row.plate,
  row.companions,
  reason(row),
  row.guardName,
  row.guardPostName,
  row.gateName,
  row.voided ? 'Anulado' : row.correction ? 'Corregido' : 'Vigente',
  row.notes,
];

/**
 * Reporte de movimientos para quien ve todo el barrio: busca por período, UF, persona, patente
 * y guardia, y lo descarga como planilla. De cada movimiento corregido se ve la última versión.
 */
@Controller('communities/:communityId/reports')
export class ReportsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('movements')
  async movements(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    await this.access.assert(user, 'movements.view_all', communityId);
    const filters = parseBody(filterSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { condition, params } = this.where(filters);
      const movements = await tx.query(
        `${MOVEMENT_SELECT} where ${condition} order by m.occurred_at desc, m.created_at desc limit ${MAX_LISTED}`,
        params,
      );
      const total = await tx.query<{ n: number }>(
        `select count(*)::int as n from movements m join lots l on l.id = m.lot_id where ${condition}`,
        params,
      );
      // Para elegir por guardia: quienes tuvieron algún turno en el barrio.
      const guards = await tx.query(
        `select u.id, u.full_name as name from users u
          where exists (select 1 from shifts s where s.user_id = u.id) order by lower(u.full_name), u.id`,
      );
      return { movements: movements.rows, total: total.rows[0].n, guards: guards.rows };
    });
  }

  /** La planilla lleva datos personales: cada descarga queda en la auditoría, con sus filtros. */
  @Get('movements/export')
  @Header('Cache-Control', 'private, no-store')
  async export(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, ...rest } = parseBody(filterSchema, query);
    const { period, rows } = await this.db.withCommunity(communityId, async (tx) => {
      const period = await this.period(tx, from, to);
      const { condition, params } = this.where({ ...rest, ...period });
      const found = await tx.query<MovementRow>(
        `${MOVEMENT_SELECT} where ${condition} order by m.occurred_at desc, m.created_at desc limit ${MAX_EXPORTED + 1}`,
        params,
      );
      if (found.rows.length > MAX_EXPORTED) {
        throw new BadRequestException('El período tiene más de 10.000 movimientos. Achicalo o sumá filtros para descargarlo.');
      }
      const used = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'report.export',
        entity: 'report',
        detail: { report: 'movements', ...period, filters: used, rows: found.rows.length },
      });
      return { period, rows: found.rows };
    });
    return new StreamableFile(toCsv(HEADER, rows.map(toLine)), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="movimientos_${period.from}_a_${period.to}.csv"`,
    });
  }

  /** El período pedido o, sin fechas, los últimos días según el reloj de la base en hora de Argentina. */
  private async period(tx: Tx, from?: string, to?: string): Promise<{ from: string; to: string }> {
    if (from !== undefined && to !== undefined) return { from, to };
    const { rows } = await tx.query<{ from: string; to: string }>(
      `select to_char(${TODAY} - ${DEFAULT_DAYS - 1}, 'YYYY-MM-DD') as "from", to_char(${TODAY}, 'YYYY-MM-DD') as "to"`,
    );
    return rows[0];
  }

  private where(filters: Filters): { condition: string; params: unknown[] } {
    const params: unknown[] = [];
    const param = (value: unknown) => `$${params.push(value)}`;
    const from = filters.from === undefined ? `(${TODAY} - ${DEFAULT_DAYS - 1})` : `${param(filters.from)}::date`;
    const to = filters.to === undefined ? TODAY : `${param(filters.to)}::date`;
    const where = [
      isLatest('m'),
      `m.occurred_at >= (${from}::timestamp at time zone '${TIME_ZONE}')`,
      `m.occurred_at < ((${to} + 1)::timestamp at time zone '${TIME_ZONE}')`,
    ];
    if (filters.lot) where.push(`search_text(l.code) = search_text(${param(filters.lot)})`);
    if (filters.person) {
      const name = param(filters.person);
      const document = param(normalizeDocumentNumber(filters.person));
      where.push(`(position(search_text(${name}) in search_text(m.full_name)) > 0 or m.document_number = ${document})`);
    }
    if (filters.plate) where.push(`position(${param(filters.plate)} in m.plate) > 0`);
    if (filters.guardId) where.push(`m.guard_user_id = ${param(filters.guardId)}`);
    if (filters.direction) where.push(`m.direction = ${param(filters.direction)}`);
    if (filters.category) where.push(`m.category = ${param(filters.category)}`);
    return { condition: where.join(' and '), params };
  }
}
