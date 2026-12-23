import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { communityRules, hostIsCurrent } from '../authorizations/authorization-data';
import { AuthorizationState, authorizationState } from '../authorizations/validity';
import { Tx } from '../db/database';
import { RESIDENT_KINDS, isEffective, isLatest, isOpenStay, linkIsCurrent, orderByKind } from './guard-data';
import { Identity } from './visit-data';

/**
 * Reglas compartidas para registrar movimientos: las usan el puesto en línea y la carga de lo que
 * se registró sin conexión.
 */

export interface MovementRow {
  id: string;
  origin_id: string;
  direction: 'entry' | 'exit';
  occurred_at: Date;
  shift_id: string;
  guard_post_id: string;
  guard_user_id: string;
  method: string;
  category: string;
  person_id: string | null;
  full_name: string;
  document_number: string | null;
  lot_id: string;
  plate: string | null;
  vehicle: string | null;
  companions: number;
  notes: string | null;
  basis: string | null;
  consultation_id: string | null;
  override_reason: string | null;
  max_stay_minutes: number | null;
  entry_origin_id: string | null;
  voided: boolean;
}

/** Por qué una autorización no sirve para entrar ahora, dicho para el guardia. */
const INVALID_AUTHORIZATION: Record<Exclude<AuthorizationState, 'valid'>, string> = {
  used: 'Esa invitación ya se usó: valía para un solo ingreso.',
  revoked: 'Esa invitación fue anulada por quien la creó.',
  upcoming: 'Esa invitación todavía no está vigente.',
  expired: 'Esa invitación está vencida.',
  out_of_schedule: 'Esa autorización no vale en este día y horario.',
};

export interface UsableAuthorization {
  id: string;
  category: string;
  guestDocument: string | null;
  plate: string | null;
  /** Permanencia máxima propia, si se anunció por horas. */
  stayMinutes: number | null;
}

export async function usableAuthorization(
  tx: Tx,
  communityId: string,
  authorizationId: string,
  lotId: string,
): Promise<UsableAuthorization> {
  const { rows } = await tx.query<{
    id: string;
    lot_id: string;
    kind: 'single' | 'range' | 'permanent';
    category: string;
    guest_document: string | null;
    plate: string | null;
    valid_from: string;
    valid_until: string | null;
    weekdays: number[] | null;
    time_from: string | null;
    time_until: string | null;
    max_uses: number | null;
    stay_minutes: number | null;
    revoked: boolean;
  }>(
    `select id, lot_id, kind, category, guest_document, plate,
            to_char(valid_from, 'YYYY-MM-DD') as valid_from, to_char(valid_until, 'YYYY-MM-DD') as valid_until,
            weekdays, to_char(time_from, 'HH24:MI') as time_from, to_char(time_until, 'HH24:MI') as time_until,
            max_uses, stay_minutes, (revoked_at is not null or not ${hostIsCurrent('a')}) as revoked
       from authorizations a where id = $1 for update`,
    [authorizationId],
  );
  const a = rows[0];
  if (!a) throw new NotFoundException('La autorización no existe en este barrio');
  if (a.lot_id !== lotId) throw new BadRequestException('Esa autorización es para otra UF.');
  const used = await tx.query<{ n: number }>(
    `select count(*)::int as n from movements m
      where m.authorization_id = $1 and m.direction = 'entry' and ${isEffective('m')}`,
    [authorizationId],
  );
  const state = authorizationState(
    {
      kind: a.kind,
      validFrom: a.valid_from,
      validUntil: a.valid_until,
      weekdays: a.weekdays,
      timeFrom: a.time_from,
      timeUntil: a.time_until,
      maxUses: a.max_uses,
      revoked: a.revoked,
    },
    used.rows[0].n,
    new Date(),
    (await communityRules(tx, communityId)).marginHours,
  );
  if (state !== 'valid') {
    throw new ConflictException({
      code: 'authorization_invalid',
      reason: state,
      message: INVALID_AUTHORIZATION[state],
    });
  }
  return { id: a.id, category: a.category, guestDocument: a.guest_document, plate: a.plate, stayMinutes: a.stay_minutes };
}

/** Vínculo vigente más fuerte de la persona con la UF, o null si no tiene. */
export async function currentLinkKind(tx: Tx, personId: string, lotId: string): Promise<string | null> {
  const { rows } = await tx.query<{ kind: string }>(
    `select k.kind from lot_links k
      where k.person_id = $1 and k.lot_id = $2 and ${linkIsCurrent('k')}
      order by ${orderByKind('k')} limit 1`,
    [personId, lotId],
  );
  return rows[0]?.kind ?? null;
}

export async function recordConsultation(
  tx: Tx,
  c: {
    communityId: string;
    lotId: string;
    who: Identity;
    outcome: 'approved' | 'rejected';
    answeredByPersonId: string;
    shiftId: string;
    guardUserId: string;
  },
): Promise<string> {
  const resident = await tx.query<{ full_name: string }>(
    `select p.full_name from lot_links k join persons p on p.id = k.person_id
      where k.lot_id = $1 and k.person_id = $2 and k.kind = any($3::text[]) and ${linkIsCurrent('k')} limit 1`,
    [c.lotId, c.answeredByPersonId, RESIDENT_KINDS],
  );
  if (!resident.rows[0]) throw new BadRequestException('Solo puede autorizar un residente vigente de la UF.');
  const { rows } = await tx.query<{ id: string }>(
    `insert into consultations (community_id, lot_id, person_id, visitor_name, visitor_document, outcome,
                                answered_by_person_id, answered_by_name, shift_id, guard_user_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      c.communityId,
      c.lotId,
      c.who.personId,
      c.who.fullName,
      c.who.documentNumber,
      c.outcome,
      c.answeredByPersonId,
      resident.rows[0].full_name,
      c.shiftId,
      c.guardUserId,
    ],
  );
  return rows[0].id;
}

/** Ingreso vigente y sin salida de esta persona, si lo hay. Sin documento ni ficha no se puede saber. */
export async function openStayOf(tx: Tx, who: Identity): Promise<(MovementRow & { lot_code: string }) | null> {
  if (who.personId === null && who.documentNumber === null) return null;
  const { rows } = await tx.query<MovementRow & { lot_code: string }>(
    `select m.*, l.code as lot_code from movements m join lots l on l.id = m.lot_id
      where ${isOpenStay('m')}
        and (($1::uuid is not null and m.person_id = $1) or ($2::text is not null and m.document_number = $2))
      order by m.occurred_at desc limit 1`,
    [who.personId, who.documentNumber],
  );
  return rows[0] ?? null;
}

/** Última versión de la cadena de correcciones a la que pertenece el movimiento. */
export async function latestOfChain(tx: Tx, movementId: string): Promise<MovementRow | null> {
  const { rows } = await tx.query<MovementRow>(
    `select m.* from movements m
      where m.origin_id = (select o.origin_id from movements o where o.id = $1) and ${isLatest('m')}`,
    [movementId],
  );
  return rows[0] ?? null;
}

export async function hasEffectiveExit(tx: Tx, entryOriginId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `select 1 from movements x where x.entry_origin_id = $1 and x.direction = 'exit' and ${isEffective('x')} limit 1`,
    [entryOriginId],
  );
  return rows.length > 0;
}

/** Registra la salida que cierra un ingreso, con los datos vigentes de ese ingreso. */
export async function insertExit(
  tx: Tx,
  communityId: string,
  entry: MovementRow,
  shift: { id: string; guardPostId: string },
  userId: string,
  method: 'manual' | 'regularization' | 'plate' | 'face' | 'tag',
  // Lo registrado sin conexión trae la hora en que pasó y el identificador del puesto.
  offline: { occurredAt: string; clientId: string | null } | null = null,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `with fresh as (select gen_random_uuid() as id)
     insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                            category, person_id, full_name, document_number, lot_id, plate, companions,
                            entry_origin_id, notes, occurred_at, offline_client_id, vehicle)
     select id, id, $1, 'exit', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
            coalesce($15::timestamptz, now()), $16, $17 from fresh
     returning id`,
    [
      communityId,
      shift.id,
      shift.guardPostId,
      userId,
      method,
      entry.category,
      entry.person_id,
      entry.full_name,
      entry.document_number,
      entry.lot_id,
      entry.plate,
      entry.companions,
      entry.origin_id,
      method === 'regularization' ? 'Salida no registrada: se cerró al registrar un nuevo ingreso.' : null,
      offline?.occurredAt ?? null,
      offline?.clientId ?? null,
      entry.vehicle,
    ],
  );
  return rows[0].id;
}
