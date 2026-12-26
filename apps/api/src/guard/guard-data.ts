import { ConflictException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { Tx } from '../db/database';

/** Todos los barrios de la fase 1 están en Argentina: el "hoy" del puesto se cuenta con esta hora. */
export const TIME_ZONE = 'America/Argentina/Buenos_Aires';
export const TODAY = `(now() at time zone '${TIME_ZONE}')::date`;

/** Vínculos que dan residencia en el lote: pueden entrar sin consulta y autorizar visitas. */
export const RESIDENT_KINDS = ['owner', 'cohabitant', 'tenant'];
const KIND_ORDER = "array['owner', 'cohabitant', 'tenant', 'employee', 'provider']";
export const orderByKind = (alias: string) => `array_position(${KIND_ORDER}, ${alias}.kind)`;

/**
 * El vínculo `alias` (una fila de `lot_links`) rige hoy: sus fechas, las del titular de su grupo y,
 * del lado del propietario, que la UF no esté alquilada. La regla vive en la base
 * (`lot_link_current`, migración 013) para que toda consulta la aplique igual.
 */
export const linkIsCurrent = (alias: string) => `lot_link_current(${alias})`;

/** `alias` es la última versión de su cadena: nadie la corrigió. */
export const isLatest = (alias: string) =>
  `not exists (select 1 from movements c where c.corrects_movement_id = ${alias}.id)`;

/** `alias` es un movimiento vigente: última versión y no anulado. */
export const isEffective = (alias: string) => `(${isLatest(alias)} and not ${alias}.voided)`;

/** `alias` es un ingreso vigente de alguien que no es residente y todavía no tiene salida vigente. */
export const isOpenStay = (alias: string) => `(
  ${alias}.direction = 'entry' and ${alias}.category <> 'resident' and ${isEffective(alias)}
  and not exists (
    select 1 from movements x
     where x.entry_origin_id = ${alias}.origin_id and x.direction = 'exit' and ${isEffective('x')}))`;

export interface Shift {
  id: string;
  guardPostId: string;
  guardPostName: string;
  gateName: string;
  startedAt: string;
  endedAt: string | null;
}

export const SHIFT_SELECT = `
  select s.id, s.guard_post_id as "guardPostId", gp.name as "guardPostName", g.name as "gateName",
         s.started_at as "startedAt", s.ended_at as "endedAt"
    from shifts s
    join guard_posts gp on gp.id = s.guard_post_id
    join gates g on g.id = gp.gate_id`;

export async function findOpenShift(tx: Tx, userId: string): Promise<Shift | null> {
  const { rows } = await tx.query<Shift>(`${SHIFT_SELECT} where s.user_id = $1 and s.ended_at is null`, [userId]);
  return rows[0] ?? null;
}

/** Turno abierto del usuario en el barrio en contexto. Sin turno no se registra nada en el puesto. */
export async function requireOpenShift(tx: Tx, userId: string): Promise<Shift> {
  const shift = await findOpenShift(tx, userId);
  if (!shift) {
    throw new ConflictException({ code: 'no_shift', message: 'Primero tomá un puesto para empezar tu turno.' });
  }
  return shift;
}

export interface LotRef {
  id: string;
  code: string;
  block: string | null;
}

export async function requireLot(tx: Tx, lotId: string): Promise<LotRef> {
  const { rows } = await tx.query<LotRef>('select id, code, block from lots where id = $1', [lotId]);
  if (!rows[0]) throw new NotFoundException('La UF no existe en este barrio');
  return rows[0];
}

/** Tipos de ingreso que la guardia elige para quien no está en el padrón. */
export const VISITOR_CATEGORIES = ['visit', 'delivery', 'service', 'provider'] as const;

/** Marca, modelo y color del vehículo, escritos como los dice la guardia. */
export const vehicleField = z.string().trim().max(80).transform((v) => (v === '' ? null : v)).nullish();

export const LOT_RETIRED = 'La UF está dada de baja. Reactivala para cargarle algo nuevo.';

/**
 * La UF existe y está en uso: para cargarle algo nuevo (gente, vehículos, expensas, actas, obras,
 * ingresos). Lo ya registrado sigue apuntando a ella aunque esté dada de baja.
 */
export async function requireActiveLot(tx: Tx, lotId: string): Promise<LotRef> {
  const { rows } = await tx.query<LotRef & { retired: boolean }>(
    'select id, code, block, retired_at is not null as retired from lots where id = $1',
    [lotId],
  );
  if (!rows[0]) throw new NotFoundException('La UF no existe en este barrio');
  if (rows[0].retired) throw new ConflictException(LOT_RETIRED);
  return { id: rows[0].id, code: rows[0].code, block: rows[0].block };
}

/** Movimiento tal como lo ve el panel, con los nombres ya resueltos. */
export const MOVEMENT_SELECT = `
  select m.id, m.origin_id as "originId", m.direction, m.occurred_at as "occurredAt", m.category, m.method,
         m.person_id as "personId", m.full_name as "fullName", m.document_number as "documentNumber",
         m.lot_id as "lotId", l.code as "lotCode", m.plate, m.vehicle, m.companions, m.notes,
         m.basis,
         case when m.basis = 'consultation' then q.answered_by_name end as "approvedBy",
         case when m.basis = 'consultation' then q.channel end as "approvalChannel",
         m.authorization_id as "authorizationId",
         -- Quien invitó: con una invitación, quien la creó; con un evento, quien lo armó.
         coalesce(a.created_by_name,
                  (select ev.created_by_name from event_guests eg join events ev on ev.id = eg.event_id
                    where eg.id = m.event_guest_id)) as "invitedBy",
         m.work_worker_id as "workerId",
         m.event_guest_id as "eventGuestId",
         exists (select 1 from movements o where o.id = m.origin_id and o.offline_client_id is not null)
           as "recordedOffline",
         m.review_flags as "reviewFlags",
         m.override_reason as "overrideReason", m.max_stay_minutes as "maxStayMinutes",
         m.curfew_at as "curfewAt",
         (select e.id from movements e where e.origin_id = m.entry_origin_id and ${isLatest('e')}) as "entryId",
         u.full_name as "guardName", gp.name as "guardPostName", g.name as "gateName",
         exists (select 1 from movement_photos ph
                  where ph.movement_id = coalesce(m.entry_origin_id, m.origin_id)) as "hasPhoto",
         case when m.corrects_movement_id is not null then
           json_build_object('correctsMovementId', m.corrects_movement_id, 'reason', m.correction_reason,
                             'by', cu.full_name, 'at', m.created_at)
         end as correction,
         m.voided
    from movements m
    join lots l on l.id = m.lot_id
    join users u on u.id = m.guard_user_id
    join guard_posts gp on gp.id = m.guard_post_id
    join gates g on g.id = gp.gate_id
    left join consultations q on q.id = m.consultation_id
    left join authorizations a on a.id = m.authorization_id
    left join users cu on cu.id = m.corrected_by_user_id`;

export const REJECTION_SELECT = `
  select q.id, q.created_at as "createdAt", q.lot_id as "lotId", l.code as "lotCode",
         q.visitor_name as "visitorName", q.visitor_document as "visitorDocument",
         q.answered_by_name as "answeredBy", q.channel, u.full_name as "guardName", gp.name as "guardPostName"
    from consultations q
    join lots l on l.id = q.lot_id
    join users u on u.id = q.guard_user_id
    join shifts s on s.id = q.shift_id
    join guard_posts gp on gp.id = s.guard_post_id`;

/** Las fechas salen de la base como Date; el panel las recibe en ISO. La de la corrección ya viene como texto. */
export async function movementById(tx: Tx, id: string): Promise<Record<string, unknown>> {
  const { rows } = await tx.query(`${MOVEMENT_SELECT} where m.id = $1`, [id]);
  return rows[0];
}

/** La patente del vehículo en que llegó un acompañante (la del ingreso del que manejaba). */
export const RIDES_WITH_PLATE = `(select d.plate from movements d where d.id = m.rides_with) as "ridesWithPlate"`;

/** Quién está adentro: ingresos vigentes sin salida. */
export const INSIDE_SELECT = `
  select m.id as "entryId", m.full_name as "fullName", m.document_number as "documentNumber", m.category,
         m.lot_id as "lotId", l.code as "lotCode", m.plate, m.vehicle, m.companions, m.occurred_at as since,
         floor(extract(epoch from (now() - m.occurred_at)) / 60)::int as "minutesInside",
         m.max_stay_minutes as "maxStayMinutes",
         coalesce(now() > m.occurred_at + make_interval(mins => m.max_stay_minutes), false) as overdue,
         m.curfew_at as "curfewAt",
         coalesce(now() >= m.curfew_at, false) as "pastCurfew",
         case when now() >= m.curfew_at then floor(extract(epoch from (now() - m.curfew_at)) / 60)::int end
           as "minutesPastCurfew",
         exists (select 1 from movement_photos ph where ph.movement_id = m.origin_id) as "hasPhoto",
         ${RIDES_WITH_PLATE}
    from movements m
    join lots l on l.id = m.lot_id
   where ${isOpenStay('m')}`;
