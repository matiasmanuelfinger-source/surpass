import { Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import { AUDIT_AREAS, AUDIT_AREA_LABEL, AUDIT_CATALOG, actionsOf } from './audit-catalog';

const PAGE = 100;
const DEFAULT_DAYS = 7;
const MAX_SPAN_DAYS = 366;

const isDay = (value: string) => {
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD').refine(isDay, 'Esa fecha no existe');
/** Un filtro que llega vacío es un filtro sin usar. */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema.optional());

const querySchema = z
  .object({
    from: optional(day),
    to: optional(day),
    area: optional(z.enum(AUDIT_AREAS)),
    actor: optional(z.string().trim().min(2, 'Escribí al menos 2 letras').max(120)),
    /** Para seguir leyendo hacia atrás: el id de la última entrada recibida. */
    before: optional(z.string().regex(/^\d{1,18}$/, 'Punto de partida inválido')),
  })
  .strict()
  .refine((q) => (q.from === undefined) === (q.to === undefined), { path: ['to'], message: 'Indicá desde y hasta' })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, { path: ['to'], message: 'El período está al revés' })
  .refine(
    (q) => q.from === undefined || q.to === undefined || (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= MAX_SPAN_DAYS,
    { path: ['to'], message: 'El período puede abarcar hasta un año' },
  );

interface Row {
  id: string;
  at: Date;
  action: string;
  actorName: string | null;
  entity: string;
  entityId: string | null;
  detail: Record<string, unknown>;
}

/**
 * Registro de auditoría de un barrio: quién hizo qué y cuándo. Solo se lee; nadie lo cambia ni lo
 * borra, tampoco desde acá. La administración ve todo; el jefe de seguridad, lo de la guardia.
 */
@Controller('communities/:communityId/audit')
export class AuditController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    const granted = await this.access.assertAny(user, ['audit.view', 'audit.view_security'], communityId);
    const input = parseBody(querySchema, query);
    const seesAll = granted.has('audit.view');
    if (!seesAll && input.area !== undefined && input.area !== 'security') {
      throw new ForbiddenException('Solo podés ver la auditoría de la guardia.');
    }
    const area = seesAll ? input.area : 'security';

    return this.db.withCommunity(communityId, async (tx) => {
      const params: unknown[] = [];
      const param = (value: unknown) => `$${params.push(value)}`;
      const from = input.from === undefined ? `(${TODAY} - ${DEFAULT_DAYS - 1})` : `${param(input.from)}::date`;
      const to = input.to === undefined ? TODAY : `${param(input.to)}::date`;
      const where = [
        `a.at >= (${from}::timestamp at time zone '${TIME_ZONE}')`,
        `a.at < ((${to} + 1)::timestamp at time zone '${TIME_ZONE}')`,
      ];
      if (area) where.push(`a.action = any(${param(actionsOf(area))}::text[])`);
      if (input.actor) where.push(`position(search_text(${param(input.actor)}) in search_text(u.full_name)) > 0`);
      if (input.before) where.push(`a.id < ${param(input.before)}::bigint`);

      // El id crece con cada entrada: ordena igual que la fecha y sirve para seguir leyendo.
      const { rows } = await tx.query<Row>(
        `select a.id::text as id, a.at, a.action, u.full_name as "actorName", a.entity, a.entity_id as "entityId", a.detail
           from audit_log a left join users u on u.id = a.actor_user_id
          where ${where.join(' and ')}
          order by a.at desc, a.id desc limit ${PAGE + 1}`,
        params,
      );
      const page = rows.slice(0, PAGE);
      return {
        entries: page.map((row) => ({
          ...row,
          label: AUDIT_CATALOG[row.action]?.label ?? row.action,
          area: AUDIT_CATALOG[row.action]?.area ?? 'other',
        })),
        nextBefore: rows.length > PAGE ? page[PAGE - 1].id : null,
        areas: (seesAll ? AUDIT_AREAS : (['security'] as const)).map((id) => ({ id, label: AUDIT_AREA_LABEL[id] })),
      };
    });
  }
}
