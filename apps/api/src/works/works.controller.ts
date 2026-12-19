import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { addDays, localToday } from '../authorizations/validity';
import { AccessService } from '../authz/access.service';
import { documentNumber, optionalText } from '../common/fields';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, TODAY, linkIsCurrent, requireActiveLot } from '../guard/guard-data';
import { isoDate } from '../registry/registry.controller';
import { workState, workerState } from './work-data';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');
const weekdays = z
  .array(z.number().int().min(1).max(7))
  .min(1, 'Elegí al menos un día de trabajo')
  .transform((days) => [...new Set(days)].sort((a, b) => a - b));
/** Una obra se carga por plazos razonables: si dura más, se extiende. */
const MAX_DAYS = 730;

const timeOrder = {
  check: (v: { timeFrom?: string; timeUntil?: string }) => !v.timeFrom || !v.timeUntil || v.timeUntil > v.timeFrom,
  params: { path: ['timeUntil'], message: 'La hora de fin tiene que ser posterior a la de inicio' },
};

const createSchema = z
  .object({
    lotId: z.string().uuid(),
    description: z.string().trim().min(1, 'Contá qué obra es').max(200),
    contractor: z.string().trim().min(1, 'Indicá la empresa o el responsable de la obra').max(120),
    managerName: optionalText(120),
    managerPhone: optionalText(40),
    validFrom: isoDate,
    validUntil: isoDate,
    weekdays,
    timeFrom: time,
    timeUntil: time,
  })
  .strict()
  .refine(timeOrder.check, timeOrder.params)
  .refine((v) => v.validUntil >= v.validFrom && v.validUntil >= localToday(), {
    path: ['validUntil'],
    message: 'La fecha de fin no puede ser anterior al inicio ni a hoy',
  })
  .refine((v) => v.validUntil <= addDays(v.validFrom, MAX_DAYS), {
    path: ['validUntil'],
    message: 'Una obra se carga por hasta dos años; si dura más, se extiende',
  });

const updateSchema = z
  .object({
    validUntil: isoDate,
    weekdays,
    timeFrom: time,
    timeUntil: time,
    managerName: optionalText(120),
    managerPhone: optionalText(40),
  })
  .partial()
  .strict()
  .refine(timeOrder.check, timeOrder.params);

const closeSchema = z.object({ reason: z.string().trim().min(1, 'Escribí el motivo').max(300) }).strict();

const workerSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120),
    documentNumber,
    insuranceUntil: isoDate.refine((d) => d >= localToday(), 'El seguro está vencido: cargá uno al día'),
  })
  .strict();
const workerUpdateSchema = z
  .object({ insuranceUntil: isoDate.refine((d) => d >= localToday(), 'El seguro está vencido: cargá uno al día') })
  .strict();

const WORKER_JSON = (w: string) => `
  coalesce((select json_agg(json_build_object(
             'id', k.id, 'fullName', k.full_name, 'documentNumber', k.document_number,
             'insuranceUntil', to_char(k.insurance_until, 'YYYY-MM-DD'), 'state', ${workerState(w, 'k')},
             'insuranceDocuments', (select count(*)::int from insurance_documents d where d.work_worker_id = k.id))
           order by lower(k.full_name), k.id)
     from work_workers k where k.work_id = ${w}.id and k.removed_at is null), '[]'::json)`;

const WORK_SELECT = `
  select w.id, w.lot_id as "lotId", l.code as "lotCode", w.description, w.contractor,
         w.manager_name as "managerName", w.manager_phone as "managerPhone",
         to_char(w.valid_from, 'YYYY-MM-DD') as "validFrom", to_char(w.valid_until, 'YYYY-MM-DD') as "validUntil",
         w.weekdays, to_char(w.time_from, 'HH24:MI') as "timeFrom", to_char(w.time_until, 'HH24:MI') as "timeUntil",
         w.created_by_name as "createdByName", w.created_at as "createdAt",
         w.closed_at as "closedAt", w.close_reason as "closeReason",
         ${workState('w')} as state,
         ${WORKER_JSON('w')} as workers
    from works w join lots l on l.id = w.lot_id`;

const WORKER_SELECT = `
  select k.id, k.full_name as "fullName", k.document_number as "documentNumber",
         to_char(k.insurance_until, 'YYYY-MM-DD') as "insuranceUntil", ${workerState('w', 'k')} as state,
         (select count(*)::int from insurance_documents d where d.work_worker_id = k.id) as "insuranceDocuments"
    from work_workers k join works w on w.id = k.work_id`;

/**
 * Obras de las UF y su personal. Las carga la administración; el puesto deja entrar a cada obrero
 * según la obra (plazo, días y horario) y su seguro.
 */
@Controller('communities/:communityId/works')
export class WorksController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /**
   * Las obras de las UF donde la persona es residente vigente, para el portal: las que siguen y
   * las de los últimos 180 días. Del personal, el nombre, el seguro y si puede entrar hoy; sin
   * documentos.
   */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'works.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `select w.id, l.code as "lotCode", w.description, w.contractor,
                w.manager_name as "managerName", w.manager_phone as "managerPhone",
                to_char(w.valid_from, 'YYYY-MM-DD') as "validFrom", to_char(w.valid_until, 'YYYY-MM-DD') as "validUntil",
                w.weekdays, to_char(w.time_from, 'HH24:MI') as "timeFrom", to_char(w.time_until, 'HH24:MI') as "timeUntil",
                ${workState('w')} as state, w.closed_at as "closedAt", w.close_reason as "closeReason",
                coalesce((select json_agg(json_build_object(
                           'fullName', k.full_name, 'insuranceUntil', to_char(k.insurance_until, 'YYYY-MM-DD'),
                           'state', ${workerState('w', 'k')})
                         order by lower(k.full_name), k.id)
                   from work_workers k where k.work_id = w.id and k.removed_at is null), '[]'::json) as workers
           from works w join lots l on l.id = w.lot_id
          where w.lot_id in (select k.lot_id from persons p join lot_links k on k.person_id = p.id
                              where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
            and coalesce(w.closed_at::date, w.valid_until) >= ${TODAY} - 180
          order by (${workState('w')} in ('active', 'upcoming')) desc, w.valid_from desc, w.created_at desc`,
        [user.id, RESIDENT_KINDS],
      );
      return rows;
    });
  }

  /** Primero las que siguen en curso o por empezar, después las vencidas y terminadas. */
  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'works.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${WORK_SELECT}
          order by (w.closed_at is null and w.valid_until >= current_date - 1) desc, w.valid_from desc, w.created_at desc
          limit 300`,
      );
      return rows;
    });
  }

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    const input = parseBody(createSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireActiveLot(tx, input.lotId);
      const { rows } = await tx.query<{ id: string }>(
        `insert into works (community_id, lot_id, description, contractor, manager_name, manager_phone, valid_from,
                            valid_until, weekdays, time_from, time_until, created_by, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [
          communityId,
          input.lotId,
          input.description,
          input.contractor,
          input.managerName,
          input.managerPhone,
          input.validFrom,
          input.validUntil,
          input.weekdays,
          input.timeFrom,
          input.timeUntil,
          user.id,
          user.fullName,
        ],
      );
      const id = rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'work.create',
        entity: 'work',
        entityId: id,
        detail: { workId: id, lotId: input.lotId, validUntil: input.validUntil },
      });
      return workById(tx, id);
    });
  }

  /** Extender el plazo, cambiar días u horario, o corregir el responsable. */
  @Patch(':workId')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    const input = parseBody(updateSchema, body);
    const sent = Object.keys(input) as (keyof typeof input)[];
    return this.db.withCommunity(communityId, async (tx) => {
      const current = await lockOpenWork(tx, workId);
      const next = {
        validUntil: input.validUntil ?? current.validUntil,
        timeFrom: input.timeFrom ?? current.timeFrom,
        timeUntil: input.timeUntil ?? current.timeUntil,
      };
      if (next.validUntil < current.validFrom) {
        throw new BadRequestException('La fecha de fin no puede ser anterior al inicio de la obra.');
      }
      if (next.timeUntil <= next.timeFrom) {
        throw new BadRequestException('La hora de fin tiene que ser posterior a la de inicio.');
      }
      await tx.query(
        `update works set valid_until = $2, weekdays = coalesce($3, weekdays), time_from = $4, time_until = $5,
                          manager_name = case when $6 then $7 else manager_name end,
                          manager_phone = case when $8 then $9 else manager_phone end
          where id = $1`,
        [
          workId,
          next.validUntil,
          input.weekdays ?? null,
          next.timeFrom,
          next.timeUntil,
          sent.includes('managerName'),
          input.managerName ?? null,
          sent.includes('managerPhone'),
          input.managerPhone ?? null,
        ],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'work.update',
        entity: 'work',
        entityId: workId,
        detail: { workId, changed: sent },
      });
      return workById(tx, workId);
    });
  }

  @Post(':workId/close')
  async close(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    const input = parseBody(closeSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await lockOpenWork(tx, workId);
      await tx.query('update works set closed_at = now(), closed_by = $2, close_reason = $3 where id = $1', [
        workId,
        user.id,
        input.reason,
      ]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'work.close',
        entity: 'work',
        entityId: workId,
        detail: { workId, reason: input.reason },
      });
      return workById(tx, workId);
    });
  }

  @Post(':workId/workers')
  async addWorker(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    const input = parseBody(workerSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await lockOpenWork(tx, workId);
      let id: string;
      try {
        const { rows } = await tx.query<{ id: string }>(
          `insert into work_workers (community_id, work_id, full_name, document_number, insurance_until, created_by)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [communityId, workId, input.fullName, input.documentNumber, input.insuranceUntil, user.id],
        );
        id = rows[0].id;
      } catch (err) {
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION)
          throw new ConflictException('Esa persona ya figura en esta obra.');
        throw err;
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'work.worker_add',
        entity: 'work',
        entityId: workId,
        detail: { workId, workerId: id, insuranceUntil: input.insuranceUntil },
      });
      return workerById(tx, id);
    });
  }

  /** Renovar el seguro de un obrero. */
  @Patch(':workId/workers/:workerId')
  async updateWorker(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Param('workerId', ParseUUIDPipe) workerId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    const input = parseBody(workerUpdateSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await lockOpenWork(tx, workId);
      await requireActiveWorker(tx, workId, workerId);
      await tx.query('update work_workers set insurance_until = $2 where id = $1', [workerId, input.insuranceUntil]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'work.worker_update',
        entity: 'work',
        entityId: workId,
        detail: { workId, workerId, insuranceUntil: input.insuranceUntil },
      });
      return workerById(tx, workerId);
    });
  }

  @Post(':workId/workers/:workerId/remove')
  async removeWorker(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Param('workerId', ParseUUIDPipe) workerId: string,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireActiveWorker(tx, workId, workerId);
      await tx.query('update work_workers set removed_at = now(), removed_by = $2 where id = $1', [workerId, user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'work.worker_remove',
        entity: 'work',
        entityId: workId,
        detail: { workId, workerId },
      });
      return { id: workerId, removed: true };
    });
  }
}

interface WorkRef {
  id: string;
  validFrom: string;
  validUntil: string;
  timeFrom: string;
  timeUntil: string;
}

/** La obra, bloqueada para este cambio, y todavía sin terminar. */
export async function lockOpenWork(tx: Tx, workId: string): Promise<WorkRef> {
  const { rows } = await tx.query<WorkRef & { closed: boolean }>(
    `select id, to_char(valid_from, 'YYYY-MM-DD') as "validFrom", to_char(valid_until, 'YYYY-MM-DD') as "validUntil",
            to_char(time_from, 'HH24:MI') as "timeFrom", to_char(time_until, 'HH24:MI') as "timeUntil",
            closed_at is not null as closed
       from works where id = $1 for update`,
    [workId],
  );
  if (!rows[0]) throw new NotFoundException('La obra no existe.');
  if (rows[0].closed) throw new ConflictException('La obra está terminada: ya no se modifica.');
  return rows[0];
}

export async function requireActiveWorker(tx: Tx, workId: string, workerId: string): Promise<void> {
  const { rows } = await tx.query('select 1 from work_workers where id = $1 and work_id = $2 and removed_at is null', [
    workerId,
    workId,
  ]);
  if (!rows[0]) throw new NotFoundException('Esa persona no figura en la obra.');
}

async function workById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${WORK_SELECT} where w.id = $1`, [id]);
  return rows[0];
}

async function workerById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${WORKER_SELECT} where k.id = $1`, [id]);
  return rows[0];
}
