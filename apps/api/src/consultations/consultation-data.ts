import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Tx } from '../db/database';
import { RESIDENT_KINDS, isEffective, linkIsCurrent } from '../guard/guard-data';
import { Identity, sameVisitor } from '../guard/visit-data';
import { ACCESS_RULES, readAccessRules, ruleSql } from '../platform/access-rules';

/**
 * Cuánto se puede responder una consulta y cuánto sirve una aprobación los fija cada barrio
 * (`consultationAnswerMinutes`, `approvalValidMinutes`). Estos son los topes: la lista de consultas
 * en curso mira hacia atrás lo suficiente para cualquier barrio.
 */
export const LONGEST_OPEN_MINUTES = ACCESS_RULES.consultationAnswerMinutes.max + ACCESS_RULES.approvalValidMinutes.max;

/** Durante cuánto sigue a la vista del puesto un rechazo hecho por el portal. */
export const REJECTION_SHOWN_MINUTES = 10;

export type RequestState = 'waiting' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'used';

export interface RequestRow {
  id: string;
  lotId: string;
  lotCode: string;
  personId: string | null;
  fullName: string;
  documentNumber: string | null;
  category: 'visit' | 'delivery' | 'service';
  plate: string | null;
  companions: number;
  notes: string | null;
  hasPhoto: boolean;
  createdAt: Date;
  cancelled: boolean;
  /** Segundos hasta que la guardia llama y hasta que el pedido vence. Negativos si ya pasó. */
  untilCall: number;
  untilExpiry: number;
  consultationId: string | null;
  outcome: 'approved' | 'rejected' | null;
  answeredBy: string | null;
  answeredAt: Date | null;
  /** Segundos desde la respuesta. */
  answeredAgo: number | null;
  /** Segundos que sirve una aprobación en este barrio. */
  approvalSeconds: number;
  /** La aprobación ya permitió un ingreso vigente. */
  used: boolean;
  /** Un supervisor pasó por alto este rechazo y la visita entró. */
  overridden: boolean;
  guardPostName: string;
  gateName: string;
}

/** Los tiempos se calculan con el reloj de la base, que es el mismo que fijó los vencimientos. */
export const REQUEST_SELECT = `
  select r.id, r.lot_id as "lotId", l.code as "lotCode", r.person_id as "personId", r.visitor_name as "fullName",
         r.visitor_document as "documentNumber", r.category, r.plate, r.companions, r.notes,
         r.photo is not null as "hasPhoto", r.created_at as "createdAt", r.cancelled_at is not null as cancelled,
         extract(epoch from (r.call_after - now()))::float8 as "untilCall",
         extract(epoch from (r.expires_at - now()))::float8 as "untilExpiry",
         q.id as "consultationId", q.outcome, q.answered_by_name as "answeredBy", q.created_at as "answeredAt",
         extract(epoch from (now() - q.created_at))::float8 as "answeredAgo",
         ${ruleSql('approvalValidMinutes', 'r.community_id')} * 60 as "approvalSeconds",
         exists (select 1 from movements m
                  where m.consultation_id = q.id and m.basis = 'consultation' and m.direction = 'entry'
                    and ${isEffective('m')}) as used,
         exists (select 1 from movements m
                  where m.consultation_id = q.id and m.basis = 'override' and m.direction = 'entry'
                    and ${isEffective('m')}) as overridden,
         gp.name as "guardPostName", g.name as "gateName"
    from consultation_requests r
    join lots l on l.id = r.lot_id
    join guard_posts gp on gp.id = r.guard_post_id
    join gates g on g.id = gp.gate_id
    left join consultations q on q.request_id = r.id`;

export function requestState(row: RequestRow): RequestState {
  if (row.outcome === 'rejected') return 'rejected';
  if (row.outcome === 'approved') {
    if (row.used) return 'used';
    return (row.answeredAgo as number) > row.approvalSeconds ? 'expired' : 'approved';
  }
  if (row.cancelled) return 'cancelled';
  return row.untilExpiry <= 0 ? 'expired' : 'waiting';
}

const secondsLeft = (seconds: number) => Math.max(0, Math.ceil(seconds));

/** El pedido como lo ve la guardia mientras espera. */
export const toGuardView = (row: RequestRow, recipients: string[]) => ({
  id: row.id,
  state: requestState(row),
  lotId: row.lotId,
  lotCode: row.lotCode,
  personId: row.personId,
  fullName: row.fullName,
  documentNumber: row.documentNumber,
  category: row.category,
  plate: row.plate,
  companions: row.companions,
  notes: row.notes,
  hasPhoto: row.hasPhoto,
  createdAt: row.createdAt,
  secondsUntilCall: secondsLeft(row.untilCall),
  secondsUntilExpiry: secondsLeft(row.untilExpiry),
  approvalMinutes: Math.round(row.approvalSeconds / 60),
  answeredBy: row.answeredBy,
  answeredAt: row.answeredAt,
  recipients,
  guardPostName: row.guardPostName,
});

/** El pedido como lo ve el residente: sin el documento de la visita. */
export const toResidentView = (row: RequestRow) => ({
  id: row.id,
  lotId: row.lotId,
  lotCode: row.lotCode,
  fullName: row.fullName,
  category: row.category,
  plate: row.plate,
  companions: row.companions,
  notes: row.notes,
  hasPhoto: row.hasPhoto,
  createdAt: row.createdAt,
  secondsLeft: secondsLeft(row.untilExpiry),
  guardPostName: row.guardPostName,
  gateName: row.gateName,
});

export async function requestById(tx: Tx, id: string): Promise<RequestRow | null> {
  const { rows } = await tx.query<RequestRow>(`${REQUEST_SELECT} where r.id = $1`, [id]);
  return rows[0] ?? null;
}

/**
 * Toma el pedido hasta el final de la operación, así una respuesta, una cancelación y un ingreso
 * sobre el mismo pedido pasan de a uno. Devuelve null si no existe en el barrio en contexto.
 */
export async function lockRequest(tx: Tx, id: string): Promise<RequestRow | null> {
  const locked = await tx.query('select id from consultation_requests where id = $1 for update', [id]);
  return locked.rows[0] ? requestById(tx, id) : null;
}

/** Residentes vigentes de la UF que pueden responder desde el portal: con cuenta activada y rol de vecino. */
export async function portalRecipients(tx: Tx, communityId: string, lotId: string): Promise<string[]> {
  const { rows } = await tx.query<{ full_name: string }>(
    `select p.full_name
       from persons p
       join users u on u.id = p.user_id and u.password_hash is not null and u.is_active
      where exists (select 1 from lot_links k
                     where k.person_id = p.id and k.lot_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
        and exists (select 1 from role_assignments ra
                     where ra.user_id = u.id and ra.community_id = $3 and ra.role = any($2::text[]))
      order by lower(p.full_name), p.id`,
    [lotId, RESIDENT_KINDS, communityId],
  );
  return rows.map((r) => r.full_name);
}

/** Cuentas de los residentes de la UF que responden la consulta: a ellas va el aviso al teléfono. */
export async function portalRecipientUsers(tx: Tx, communityId: string, lotId: string): Promise<string[]> {
  const { rows } = await tx.query<{ user_id: string }>(
    `select distinct u.id as user_id
       from persons p
       join users u on u.id = p.user_id and u.password_hash is not null and u.is_active
      where exists (select 1 from lot_links k
                     where k.person_id = p.id and k.lot_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
        and exists (select 1 from role_assignments ra
                     where ra.user_id = u.id and ra.community_id = $3 and ra.role = any($2::text[]))`,
    [lotId, RESIDENT_KINDS, communityId],
  );
  return rows.map((r) => r.user_id);
}

/** Segundos que la guardia espera la respuesta antes de llamar por teléfono. */
export async function consultationTimeout(tx: Tx, communityId: string): Promise<number> {
  return (await readAccessRules(tx, communityId)).consultationTimeoutSeconds;
}

/** Cuántos minutos tiene la UF para responder una consulta en este barrio. */
export async function consultationLifetimeMinutes(tx: Tx, communityId: string): Promise<number> {
  return (await readAccessRules(tx, communityId)).consultationAnswerMinutes;
}

/** Pedido que todavía espera respuesta por la misma visita a la misma UF, si lo hay. */
export async function waitingRequest(tx: Tx, lotId: string, who: Identity): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `select r.id from consultation_requests r
      where r.lot_id = $1 and r.cancelled_at is null and r.expires_at > now()
        and not exists (select 1 from consultations q where q.request_id = r.id)
        and ${sameVisitor('r', '$2', '$3', '$4')}
      order by r.created_at desc limit 1`,
    [lotId, who.documentNumber, who.personId, who.fullName],
  );
  return rows[0]?.id ?? null;
}

export interface ApprovedRequest {
  id: string;
  consultationId: string;
  category: string;
  hasPhoto: boolean;
}

/**
 * Aprobación de la UF con la que se quiere registrar un ingreso, si sirve ahora. El pedido queda
 * tomado hasta el final: dos puestos no usan dos veces la misma aprobación.
 */
export async function usableApproval(tx: Tx, requestId: string, lotId: string, who: Identity): Promise<ApprovedRequest> {
  const row = await lockRequest(tx, requestId);
  if (!row) throw new NotFoundException('La consulta no existe en este barrio');
  if (row.lotId !== lotId) throw new BadRequestException('Esa consulta fue por otra UF.');
  const same = await tx.query<{ same: boolean }>(
    `select ${sameVisitor('r', '$2', '$3', '$4')} as same from consultation_requests r where r.id = $1`,
    [requestId, who.documentNumber, who.personId, who.fullName],
  );
  if (!same.rows[0].same) throw new BadRequestException('Esa consulta fue por otra persona.');

  const state = requestState(row);
  if (state === 'approved') {
    return { id: row.id, consultationId: row.consultationId as string, category: row.category, hasPhoto: row.hasPhoto };
  }
  const problems: Record<Exclude<RequestState, 'approved'>, { code: string; message: string }> = {
    waiting: { code: 'needs_approval', message: 'La UF todavía no respondió la consulta.' },
    rejected: {
      code: 'rejected',
      message: 'La UF rechazó esta visita. Solo un supervisor puede autorizar el ingreso, con motivo escrito.',
    },
    cancelled: { code: 'request_cancelled', message: 'Esa consulta fue retirada. Volvé a consultar a la UF.' },
    used: { code: 'request_used', message: 'Esa aprobación ya se usó para un ingreso.' },
    expired: {
      code: 'request_expired',
      message: row.outcome
        ? 'Esa aprobación venció. Volvé a consultar a la UF.'
        : 'Esa consulta venció sin respuesta. Llamá a la UF o volvé a consultar.',
    },
  };
  throw new ConflictException(problems[state]);
}
