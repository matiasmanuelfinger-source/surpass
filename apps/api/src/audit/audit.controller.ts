import { Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import { DEFAULT_DAYS, checkPeriod, optional, periodFields } from '../reports/period';
import { AUDIT_AREAS, AUDIT_AREA_LABEL, AUDIT_CATALOG, actionsOf } from './audit-catalog';
import { describeDetail, namesFor } from './audit-detail';

const PAGE = 100;

const actor = optional(z.string().trim().min(2, 'Escribí al menos 2 letras').max(120));
/** Para seguir leyendo hacia atrás: el id de la última entrada recibida. */
const before = optional(z.string().regex(/^\d{1,18}$/, 'Punto de partida inválido'));

const querySchema = z
  .object({ ...periodFields, area: optional(z.enum(AUDIT_AREAS)), actor, before })
  .strict()
  .superRefine(checkPeriod);
const platformSchema = z
  .object({
    ...periodFields,
    actor,
    before,
    action: optional(z.string().refine((a) => a in AUDIT_CATALOG, 'Esa acción no existe.')),
  })
  .strict()
  .superRefine(checkPeriod);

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

    return this.db.withCommunity(communityId, async (tx) => ({
      ...(await readAudit(tx, { ...input, actions: area ? actionsOf(area) : undefined })),
      areas: (seesAll ? AUDIT_AREAS : (['security'] as const)).map((id) => ({ id, label: AUDIT_AREA_LABEL[id] })),
    }));
  }
}

/**
 * Auditoría de la plataforma: lo que se hizo sin barrio, como crear un barrio, facturar o que una
 * persona cierre sus sesiones. Solo el super admin.
 */
@Controller('platform/audit')
export class PlatformAuditController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    this.access.assertPlatform(user, 'platform.manage');
    const { action, ...input } = parseBody(platformSchema, query);
    // Fuera de un barrio, la seguridad por fila deja ver solo las entradas sin barrio.
    return this.db.transaction(async (tx) => {
      const present = await tx.query<{ action: string }>('select distinct action from audit_log');
      const actions = present.rows
        .map((r) => ({ id: r.action, label: AUDIT_CATALOG[r.action]?.label ?? r.action }))
        .sort((a, b) => a.label.localeCompare(b.label, 'es'));
      return { ...(await readAudit(tx, { ...input, actions: action ? [action] : undefined })), actions };
    });
  }
}

/** Una página de auditoría, lo más nuevo primero, con cada detalle dicho en castellano. */
async function readAudit(
  tx: Tx,
  input: { from?: string; to?: string; actor?: string; before?: string; actions?: readonly string[] },
) {
  const params: unknown[] = [];
  const param = (value: unknown) => `$${params.push(value)}`;
  const from = input.from === undefined ? `(${TODAY} - ${DEFAULT_DAYS - 1})` : `${param(input.from)}::date`;
  const to = input.to === undefined ? TODAY : `${param(input.to)}::date`;
  const where = [
    `a.at >= (${from}::timestamp at time zone '${TIME_ZONE}')`,
    `a.at < ((${to} + 1)::timestamp at time zone '${TIME_ZONE}')`,
  ];
  if (input.actions) where.push(`a.action = any(${param(input.actions)}::text[])`);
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
  const names = await namesFor(
    tx,
    page.map((row) => row.detail),
  );
  return {
    entries: page.map((row) => ({
      ...row,
      label: AUDIT_CATALOG[row.action]?.label ?? row.action,
      area: AUDIT_CATALOG[row.action]?.area ?? 'other',
      facts: describeDetail(row.detail, names),
    })),
    nextBefore: rows.length > PAGE ? page[PAGE - 1].id : null,
  };
}
