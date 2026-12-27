import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE, isEffective } from '../guard/guard-data';
import { toCsv } from './csv';
import { checkPeriod, csvDate, csvDay, csvTime, inPeriod, optional, periodFields, resolvePeriod } from './period';

/** Lo que muestra la pantalla. La planilla trae todo el período, hasta `MAX_EXPORTED`. */
const MAX_LISTED = 500;
const MAX_EXPORTED = 10_000;

const lotFilterSchema = z
  .object({ ...periodFields, lot: optional(z.string().trim().max(30)) })
  .strict()
  .superRefine(checkPeriod);
const periodSchema = z.object(periodFields).strict().superRefine(checkPeriod);

const CATEGORY_LABEL: Record<string, string> = {
  resident: 'Residente',
  employee: 'Empleado',
  provider: 'Proveedor',
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
};

/** Día de Argentina en que cayó `column`. */
const localDay = (column: string) => `(${column} at time zone '${TIME_ZONE}')::date`;

/**
 * Rechazos del período: consultas que la UF rechazó (por teléfono o desde el portal) e intentos
 * frenados por la lista de bloqueo, que viven en la auditoría. `$1` y `$2` son el período.
 */
const REJECTIONS = `
  select q.created_at as at, 'consultation' as kind, q.visitor_name as "fullName",
         q.visitor_document as "documentNumber", l.code as "lotCode",
         'Rechazó ' || q.answered_by_name || case when q.channel = 'portal' then ' desde el portal' else ' por teléfono' end
           as detail,
         u.full_name as "guardName", gp.name as "guardPostName"
    from consultations q
    join lots l on l.id = q.lot_id
    join users u on u.id = q.guard_user_id
    join shifts s on s.id = q.shift_id
    join guard_posts gp on gp.id = s.guard_post_id
   where q.outcome = 'rejected' and ${inPeriod('q.created_at', '$1', '$2')}
  union all
  select a.at, 'block', coalesce(nullif(trim(a.detail->>'fullName'), ''), b.full_name),
         coalesce(a.detail->>'documentNumber', b.document_number), l.code,
         case when a.detail ? 'deviceId' then 'Leído por un equipo del acceso: '
              when a.detail->>'offline' = 'true' then 'Anotado sin conexión y marcado para revisar: '
              else '' end || coalesce(b.reason, 'bloqueo'),
         u.full_name,
         (select gp.name from shifts s join guard_posts gp on gp.id = s.guard_post_id
           where s.user_id = a.actor_user_id and s.started_at <= a.at and (s.ended_at is null or s.ended_at >= a.at)
           order by s.started_at desc limit 1)
    from audit_log a
    left join block_list_entries b on b.id::text = a.entity_id
    left join lots l on l.id::text = a.detail->>'lotId'
    left join users u on u.id = a.actor_user_id
   where a.action = 'block.hit' and ${inPeriod('a.at', '$1', '$2')}`;

/**
 * Ingresos del período con tope de permanencia que lo pasaron: salieron después del tope o siguen
 * adentro pasado el tope. Los residentes no tienen tope. `$1` y `$2` son el período.
 */
const OVERSTAYS = `
  with stays as (
    select m.id as "entryId", m.full_name as "fullName", m.document_number as "documentNumber", m.category,
           l.code as "lotCode", m.plate, m.occurred_at as "enteredAt", x.occurred_at as "exitedAt",
           m.max_stay_minutes as "maxStayMinutes", gp.name as "guardPostName"
      from movements m
      join lots l on l.id = m.lot_id
      join guard_posts gp on gp.id = m.guard_post_id
      left join lateral (
        select e.occurred_at from movements e
         where e.entry_origin_id = m.origin_id and e.direction = 'exit' and ${isEffective('e')}
         order by e.occurred_at limit 1) x on true
     where m.direction = 'entry' and m.category <> 'resident' and m.max_stay_minutes is not null
       and ${isEffective('m')} and ${inPeriod('m.occurred_at', '$1', '$2')}
  )
  select *, floor(extract(epoch from (coalesce("exitedAt", now()) - "enteredAt")) / 60)::int - "maxStayMinutes"
           as "minutesOver"
    from stays
   where coalesce("exitedAt", now()) > "enteredAt" + make_interval(mins => "maxStayMinutes")`;

/**
 * Ingresos del período con toque de queda que lo pasaron: salieron después de la hora fijada al
 * entrar o siguen adentro pasada esa hora. `$1` y `$2` son el período.
 */
const CURFEW = `
  with stays as (
    select m.id as "entryId", m.full_name as "fullName", m.document_number as "documentNumber", m.category,
           l.code as "lotCode", m.plate, m.occurred_at as "enteredAt", m.curfew_at as "curfewAt",
           x.occurred_at as "exitedAt", gp.name as "guardPostName"
      from movements m
      join lots l on l.id = m.lot_id
      join guard_posts gp on gp.id = m.guard_post_id
      left join lateral (
        select e.occurred_at from movements e
         where e.entry_origin_id = m.origin_id and e.direction = 'exit' and ${isEffective('e')}
         order by e.occurred_at limit 1) x on true
     where m.direction = 'entry' and m.curfew_at is not null
       and ${isEffective('m')} and ${inPeriod('m.occurred_at', '$1', '$2')}
  )
  select *, floor(extract(epoch from (coalesce("exitedAt", now()) - "curfewAt")) / 60)::int as "minutesPast"
    from stays
   where coalesce("exitedAt", now()) > "curfewAt"`;

interface CurfewRow {
  entryId: string;
  fullName: string;
  documentNumber: string | null;
  category: string;
  lotCode: string;
  plate: string | null;
  enteredAt: Date;
  curfewAt: Date;
  exitedAt: Date | null;
  minutesPast: number;
  guardPostName: string;
}

const CURFEW_HEADER = [
  'Ingreso',
  'Hora',
  'Toque de queda',
  'Salida',
  'Hora de salida',
  'Tipo',
  'Nombre',
  'Documento',
  'UF',
  'Minutos de más',
  'Puesto',
];
const curfewLine = (row: CurfewRow) => [
  csvDate(row.enteredAt),
  csvTime(row.enteredAt),
  csvTime(row.curfewAt),
  row.exitedAt ? csvDate(row.exitedAt) : 'Sigue adentro',
  row.exitedAt ? csvTime(row.exitedAt) : '',
  CATEGORY_LABEL[row.category] ?? row.category,
  row.fullName,
  row.documentNumber,
  row.lotCode,
  row.minutesPast,
  row.guardPostName,
];

interface RejectionRow {
  at: Date;
  kind: 'consultation' | 'block';
  fullName: string;
  documentNumber: string | null;
  lotCode: string | null;
  detail: string;
  guardName: string | null;
  guardPostName: string | null;
}

interface OverstayRow {
  entryId: string;
  fullName: string;
  documentNumber: string | null;
  category: string;
  lotCode: string;
  plate: string | null;
  enteredAt: Date;
  exitedAt: Date | null;
  maxStayMinutes: number;
  minutesOver: number;
  guardPostName: string;
}

interface DayTotals {
  day: string;
  entries: number;
  exits: number;
  rejections: number;
  blocked: number;
  overstays: number;
  curfew: number;
}

const REJECTIONS_HEADER = ['Fecha', 'Hora', 'Motivo', 'Nombre', 'Documento', 'UF', 'Detalle', 'Guardia', 'Puesto'];
const rejectionLine = (row: RejectionRow) => [
  csvDate(row.at),
  csvTime(row.at),
  row.kind === 'consultation' ? 'Rechazó la UF' : 'Lista de bloqueo',
  row.fullName,
  row.documentNumber,
  row.lotCode,
  row.detail,
  row.guardName,
  row.guardPostName,
];

const OVERSTAYS_HEADER = [
  'Ingreso',
  'Hora',
  'Salida',
  'Hora de salida',
  'Tipo',
  'Nombre',
  'Documento',
  'UF',
  'Tope (minutos)',
  'Minutos de más',
  'Puesto',
];
const overstayLine = (row: OverstayRow) => [
  csvDate(row.enteredAt),
  csvTime(row.enteredAt),
  row.exitedAt ? csvDate(row.exitedAt) : 'Sigue adentro',
  row.exitedAt ? csvTime(row.exitedAt) : '',
  CATEGORY_LABEL[row.category] ?? row.category,
  row.fullName,
  row.documentNumber,
  row.lotCode,
  row.maxStayMinutes,
  row.minutesOver,
  row.guardPostName,
];

const TOTALS_HEADER = ['Día', 'Ingresos', 'Egresos', 'Rechazos', 'Frenados por bloqueo', 'Permanencias excedidas', 'Pasaron el toque de queda'];

/**
 * Reportes para quien ve todo el barrio, además del de movimientos: rechazos, permanencias
 * excedidas y totales por día, por puesto y por tipo. Cada planilla se audita.
 */
@Controller('communities/:communityId/reports')
export class AnalysisReportsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('rejections')
  async rejections(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, lot } = parseBody(lotFilterSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { rows, total } = await this.listed<RejectionRow>(tx, REJECTIONS, 'at', period, lot, MAX_LISTED);
      return { rejections: rows, total };
    });
  }

  @Get('rejections/export')
  @Header('Cache-Control', 'private, no-store')
  async exportRejections(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, lot } = parseBody(lotFilterSchema, query);
    const { period, rows } = await this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { rows } = await this.listed<RejectionRow>(tx, REJECTIONS, 'at', period, lot, MAX_EXPORTED + 1);
      this.refuseTooMany(rows.length, 'rechazos');
      await this.audit(tx, user, communityId, 'rejections', period, { lot }, rows.length);
      return { period, rows };
    });
    return this.file('rechazos', period, toCsv(REJECTIONS_HEADER, rows.map(rejectionLine)));
  }

  @Get('overstays')
  async overstays(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, lot } = parseBody(lotFilterSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { rows, total } = await this.listed<OverstayRow>(tx, OVERSTAYS, '"enteredAt"', period, lot, MAX_LISTED);
      return { overstays: rows, total };
    });
  }

  @Get('overstays/export')
  @Header('Cache-Control', 'private, no-store')
  async exportOverstays(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, lot } = parseBody(lotFilterSchema, query);
    const { period, rows } = await this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { rows } = await this.listed<OverstayRow>(tx, OVERSTAYS, '"enteredAt"', period, lot, MAX_EXPORTED + 1);
      this.refuseTooMany(rows.length, 'permanencias excedidas');
      await this.audit(tx, user, communityId, 'overstays', period, { lot }, rows.length);
      return { period, rows };
    });
    return this.file('permanencias', period, toCsv(OVERSTAYS_HEADER, rows.map(overstayLine)));
  }

  @Get('curfew')
  async curfew(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, lot } = parseBody(lotFilterSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { rows, total } = await this.listed<CurfewRow>(tx, CURFEW, '"enteredAt"', period, lot, MAX_LISTED);
      return { curfew: rows, total };
    });
  }

  @Get('curfew/export')
  @Header('Cache-Control', 'private, no-store')
  async exportCurfew(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to, lot } = parseBody(lotFilterSchema, query);
    const { period, rows } = await this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { rows } = await this.listed<CurfewRow>(tx, CURFEW, '"enteredAt"', period, lot, MAX_EXPORTED + 1);
      this.refuseTooMany(rows.length, 'ingresos que pasaron el toque de queda');
      await this.audit(tx, user, communityId, 'curfew', period, { lot }, rows.length);
      return { period, rows };
    });
    return this.file('toque-de-queda', period, toCsv(CURFEW_HEADER, rows.map(curfewLine)));
  }

  @Get('totals')
  async totals(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to } = parseBody(periodSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      return { ...period, ...(await this.counted(tx, period)) };
    });
  }

  @Get('totals/export')
  @Header('Cache-Control', 'private, no-store')
  async exportTotals(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'movements.view_all', communityId);
    const { from, to } = parseBody(periodSchema, query);
    const { period, days, total } = await this.db.withCommunity(communityId, async (tx) => {
      const period = await resolvePeriod(tx, from, to);
      const { days, total } = await this.counted(tx, period);
      await this.audit(tx, user, communityId, 'totals', period, {}, days.length);
      return { period, days, total };
    });
    const line = (label: string, t: Omit<DayTotals, 'day'>) => [
      label,
      t.entries,
      t.exits,
      t.rejections,
      t.blocked,
      t.overstays,
      t.curfew,
    ];
    const lines = [...days.map((d) => line(csvDay(d.day), d)), line('Total', total)];
    return this.file('totales', period, toCsv(TOTALS_HEADER, lines));
  }

  /** Las filas de un reporte, filtradas por UF si se pidió, lo más nuevo primero, con el total. */
  private async listed<R>(
    tx: Tx,
    source: string,
    orderBy: string,
    period: { from: string; to: string },
    lot: string | undefined,
    limit: number,
  ): Promise<{ rows: R[]; total: number }> {
    const params: unknown[] = [period.from, period.to];
    const where = lot === undefined ? 'true' : `search_text(r."lotCode") = search_text($${params.push(lot)})`;
    const { rows } = await tx.query<R & { total: number }>(
      `select r.*, count(*) over ()::int as total from (${source}) r where ${where} order by r.${orderBy} desc limit ${limit}`,
      params,
    );
    const total = rows[0]?.total ?? 0;
    return { rows: rows.map(({ total: _total, ...row }) => row as R), total };
  }

  private async counted(tx: Tx, period: { from: string; to: string }) {
    const params = [period.from, period.to];
    const { rows: days } = await tx.query<DayTotals>(
      // Cada parte se cuenta una sola vez por día y después se junta: contar día por día dentro de
      // cada parte tardaba decenas de segundos con un año de movimientos.
      `with movs as (
         select ${localDay('m.occurred_at')} as day,
                count(*) filter (where m.direction = 'entry') as entries,
                count(*) filter (where m.direction = 'exit') as exits
           from movements m
          where ${isEffective('m')} and ${inPeriod('m.occurred_at', '$1', '$2')}
          group by 1),
       rejected as (
         select ${localDay('q.created_at')} as day, count(*) as n from consultations q
          where q.outcome = 'rejected' and ${inPeriod('q.created_at', '$1', '$2')}
          group by 1),
       blocked as (
         select ${localDay('a.at')} as day, count(*) as n from audit_log a
          where a.action = 'block.hit' and ${inPeriod('a.at', '$1', '$2')}
          group by 1),
       overstays as (select ${localDay('o."enteredAt"')} as day, count(*) as n from (${OVERSTAYS}) o group by 1),
       curfew as (select ${localDay('c."enteredAt"')} as day, count(*) as n from (${CURFEW}) c group by 1)
       select to_char(d.day, 'YYYY-MM-DD') as day,
              coalesce(movs.entries, 0)::int as entries,
              coalesce(movs.exits, 0)::int as exits,
              coalesce(rejected.n, 0)::int as rejections,
              coalesce(blocked.n, 0)::int as blocked,
              coalesce(overstays.n, 0)::int as overstays,
              coalesce(curfew.n, 0)::int as curfew
         from (select g::date as day from generate_series($1::date, $2::date, interval '1 day') g) d
         left join movs on movs.day = d.day
         left join rejected on rejected.day = d.day
         left join blocked on blocked.day = d.day
         left join overstays on overstays.day = d.day
         left join curfew on curfew.day = d.day
        order by d.day`,
      params,
    );
    const { rows: posts } = await tx.query(
      `select gp.id, gp.name,
              count(*) filter (where m.direction = 'entry')::int as entries,
              count(*) filter (where m.direction = 'exit')::int as exits
         from movements m join guard_posts gp on gp.id = m.guard_post_id
        where ${isEffective('m')} and ${inPeriod('m.occurred_at', '$1', '$2')}
        group by gp.id, gp.name order by lower(gp.name), gp.id`,
      params,
    );
    const { rows: categories } = await tx.query(
      `select m.category, count(*)::int as entries from movements m
        where m.direction = 'entry' and ${isEffective('m')} and ${inPeriod('m.occurred_at', '$1', '$2')}
        group by m.category order by entries desc, m.category`,
      params,
    );
    const sum = (key: keyof Omit<DayTotals, 'day'>) => days.reduce((acc, d) => acc + d[key], 0);
    const total = {
      entries: sum('entries'),
      exits: sum('exits'),
      rejections: sum('rejections'),
      blocked: sum('blocked'),
      overstays: sum('overstays'),
      curfew: sum('curfew'),
    };
    return { days, posts, categories, total };
  }

  private refuseTooMany(rows: number, what: string): void {
    if (rows > MAX_EXPORTED) {
      throw new BadRequestException(
        `El período tiene más de 10.000 ${what}. Achicalo o sumá filtros para descargarlo.`,
      );
    }
  }

  /** La planilla lleva datos personales: cada descarga queda en la auditoría, con sus filtros. */
  private audit(
    tx: Tx,
    user: AuthUser,
    communityId: string,
    report: string,
    period: { from: string; to: string },
    filters: Record<string, unknown>,
    rows: number,
  ) {
    const used = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined));
    return writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'report.export',
      entity: 'report',
      detail: { report, ...period, filters: used, rows },
    });
  }

  private file(name: string, period: { from: string; to: string }, body: Buffer): StreamableFile {
    return new StreamableFile(body, {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${name}_${period.from}_a_${period.to}.csv"`,
    });
  }
}
