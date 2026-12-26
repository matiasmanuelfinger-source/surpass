import { insuranceRefusal } from '../insurance/insurance-rule';
import { ConflictException, HttpException } from '@nestjs/common';
import { writeAudit } from '../audit/audit';
import { Tx } from '../db/database';
import { activeBlockFor } from '../guard/block-list';
import { RESIDENT_KINDS, isOpenStay, linkIsCurrent, orderByKind } from '../guard/guard-data';
import { MovementRow, insertExit, openStayOf, usableAuthorization } from '../guard/movement-rules';
import { Identity, identityKey, lock } from '../guard/visit-data';
import { curfewAt, stayLimit } from '../platform/access-rules';
import { normalizeDocumentNumber, normalizePlate } from '../registry/normalize';
import { usableWorker } from '../works/work-data';
import { decideSectorRead } from '../sectors/sector-rules';
import { NOT_A_READER, queueOpen } from './barrier-relay';

export type DeviceKind = 'plate_camera' | 'face_terminal' | 'tag_reader';
/** Todo lo que se da de alta en Equipos: los que leen y el relé que abre la barrera. */
export type AnyDeviceKind = DeviceKind | 'barrier_relay';
export type Decision = 'opened' | 'guard' | 'refused' | 'no_shift' | 'repeat';

export interface DeviceRow {
  id: string;
  community_id: string;
  /** Puesto del acceso o sector del barrio donde está el equipo: uno de los dos. */
  guard_post_id: string | null;
  sector_id: string | null;
  name: string;
  kind: DeviceKind;
  direction: 'entry' | 'exit';
}

export interface ReadResult {
  readId: string;
  decision: Decision;
  reason: string;
  fullName: string | null;
  lotCode: string | null;
  movementId: string | null;
}

/** Método con el que queda el movimiento, según qué equipo lo leyó. */
const METHOD: Record<DeviceKind, 'plate' | 'face' | 'tag'> = {
  plate_camera: 'plate',
  face_terminal: 'face',
  tag_reader: 'tag',
};

/** Una cámara manda la misma patente varias veces mientras el auto está frente a ella. */
const REPEAT_SECONDS = 60;

const NOT_FOUND = 'No figura en el padrón ni tiene invitación: decidí desde el puesto.';
const NO_SHIFT = 'No hay un guardia de turno en este puesto: la barrera no se abre sola.';
const NOT_INSIDE = 'No figura adentro ni como residente: decidí desde el puesto.';

/** Lo que manda cada equipo, escrito como lo guarda SurPass. */
export function normalizeValue(kind: DeviceKind, value: string): string {
  if (kind === 'plate_camera') return normalizePlate(value);
  if (kind === 'tag_reader') return value.replace(/[\s.:-]/g, '').toUpperCase();
  return normalizeDocumentNumber(value);
}

/** Quién es, según lo leído: un vecino con vínculo vigente, una invitación o una obra. */
interface Match {
  who: Identity;
  lotId: string;
  lotCode: string;
  plate: string | null;
  category: string;
  basis: 'registry' | 'authorization' | 'work';
  reason: string;
  authorizationId: string | null;
  workerId: string | null;
  resident: boolean;
}

export interface Holder {
  personId: string;
  fullName: string;
  documentNumber: string | null;
  lotId: string;
  lotCode: string;
  kind: string;
  plate: string | null;
}

/** Vínculos vigentes de quien tiene el vehículo (por patente o por TAG) o el documento (facial). */
export async function holders(tx: Tx, kind: DeviceKind, value: string): Promise<Holder[]> {
  const select = `select p.id as "personId", p.full_name as "fullName", p.document_number as "documentNumber",
                         k.lot_id as "lotId", l.code as "lotCode", k.kind`;
  if (kind === 'face_terminal') {
    const { rows } = await tx.query<Holder>(
      `${select}, null::text as plate
         from persons p join lot_links k on k.person_id = p.id and ${linkIsCurrent('k')} join lots l on l.id = k.lot_id
        where p.document_number = $1
        order by ${orderByKind('k')}`,
      [value],
    );
    return rows;
  }
  const vehicle =
    kind === 'plate_camera'
      ? 'v.plate = $1'
      : 'v.id in (select t.vehicle_id from vehicle_tags t where t.tag_number = $1 and t.removed_at is null)';
  const { rows } = await tx.query<Holder>(
    `${select}, v.plate
       from vehicles v
       join persons p on p.id = v.person_id
       join lot_links k on k.person_id = p.id and ${linkIsCurrent('k')} and (v.lot_id is null or k.lot_id = v.lot_id)
       join lots l on l.id = k.lot_id
      where ${vehicle}
      order by ${orderByKind('k')}`,
    [value],
  );
  return rows;
}

async function findMatch(tx: Tx, communityId: string, kind: DeviceKind, value: string): Promise<Match | null> {
  const found = await holders(tx, kind, value);
  // Un empleado o proveedor sin el seguro al día no abre solo si el barrio lo pide: decide el guardia.
  let holder: Holder | undefined;
  for (const candidate of found) {
    if (!(await insuranceRefusal(tx, communityId, candidate.personId, candidate.kind))) {
      holder = candidate;
      break;
    }
  }
  if (holder) {
    const resident = RESIDENT_KINDS.includes(holder.kind);
    return {
      who: { personId: holder.personId, fullName: holder.fullName, documentNumber: holder.documentNumber },
      lotId: holder.lotId,
      lotCode: holder.lotCode,
      plate: holder.plate,
      category: resident ? 'resident' : holder.kind,
      basis: 'registry',
      reason: resident ? `Residente de la UF ${holder.lotCode}` : `Figura en el padrón de la UF ${holder.lotCode}`,
      authorizationId: null,
      workerId: null,
      resident,
    };
  }
  if (kind === 'plate_camera') {
    // Una invitación con esa patente que sirva ahora, la más nueva primero.
    const { rows } = await tx.query<{
      id: string;
      lot_id: string;
      code: string;
      guest_name: string;
      guest_document: string | null;
      host: string;
    }>(
      `select a.id, a.lot_id, l.code, a.guest_name, a.guest_document, a.created_by_name as host
         from authorizations a join lots l on l.id = a.lot_id
        where a.plate = $1 and a.revoked_at is null
        order by a.created_at desc limit 10`,
      [value],
    );
    for (const row of rows) {
      try {
        const authorization = await usableAuthorization(tx, communityId, row.id, row.lot_id);
        return {
          who: { personId: null, fullName: row.guest_name, documentNumber: row.guest_document },
          lotId: row.lot_id,
          lotCode: row.code,
          plate: value,
          category: authorization.category,
          basis: 'authorization',
          reason: `Invitación de ${row.host}`,
          authorizationId: authorization.id,
          workerId: null,
          resident: false,
        };
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
      }
    }
  }
  if (kind === 'face_terminal') {
    const { rows } = await tx.query<{ id: string; full_name: string; lot_id: string; code: string }>(
      `select k.id, k.full_name, w.lot_id, l.code
         from work_workers k join works w on w.id = k.work_id join lots l on l.id = w.lot_id
        where k.document_number = $1 and k.removed_at is null and w.closed_at is null`,
      [value],
    );
    for (const row of rows) {
      try {
        const worker = await usableWorker(tx, row.id, row.lot_id, value);
        return {
          who: { personId: null, fullName: row.full_name, documentNumber: value },
          lotId: row.lot_id,
          lotCode: row.code,
          plate: null,
          category: 'provider',
          basis: 'work',
          reason: `Obra de la UF ${row.code}`,
          authorizationId: null,
          workerId: worker.id,
          resident: false,
        };
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
      }
    }
  }
  return null;
}

/** Ingreso sin salida que corresponde a lo leído: por la patente o por la persona. */
async function openStayFor(tx: Tx, kind: DeviceKind, value: string): Promise<MovementRow | null> {
  let plate: string | null = kind === 'plate_camera' ? value : null;
  if (kind === 'tag_reader') {
    const { rows } = await tx.query<{ plate: string }>(
      `select v.plate from vehicle_tags t join vehicles v on v.id = t.vehicle_id where t.tag_number = $1 and t.removed_at is null`,
      [value],
    );
    plate = rows[0]?.plate ?? null;
  }
  if (plate) {
    const { rows } = await tx.query<MovementRow>(
      `select m.* from movements m where ${isOpenStay('m')} and m.plate = $1 order by m.occurred_at desc limit 1`,
      [plate],
    );
    return rows[0] ?? null;
  }
  if (kind === 'face_terminal') return openStayOf(tx, { personId: null, fullName: '', documentNumber: value });
  return null;
}

/**
 * Decide qué hacer con una lectura: abrir y registrar, frenar a un bloqueado o dejarle la
 * decisión al guardia. La lectura queda guardada siempre, con lo que se decidió.
 */
export async function processRead(
  tx: Tx,
  device: DeviceRow,
  rawValue: string,
  options: { simulated: boolean },
): Promise<ReadResult> {
  if ((device.kind as AnyDeviceKind) === 'barrier_relay') throw new ConflictException(NOT_A_READER);
  const communityId = device.community_id;
  const value = normalizeValue(device.kind, rawValue);
  await lock(tx, `device:${device.id}:${value}`);

  const record = async (
    decision: Decision,
    reason: string,
    extra: { who?: Identity | null; lotId?: string | null; lotCode?: string | null; movementId?: string | null } = {},
  ): Promise<ReadResult> => {
    const { rows } = await tx.query<{ id: string }>(
      `insert into device_reads (community_id, device_id, value, decision, reason, person_id, full_name, lot_id, movement_id, simulated)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [
        communityId,
        device.id,
        value,
        decision,
        reason,
        extra.who?.personId ?? null,
        extra.who?.fullName ?? null,
        extra.lotId ?? null,
        extra.movementId ?? null,
        options.simulated,
      ],
    );
    if (decision === 'opened') {
      await queueOpen(tx, { communityId, deviceId: device.id, reason, readId: rows[0].id });
    }
    return {
      readId: rows[0].id,
      decision,
      reason,
      fullName: extra.who?.fullName ?? null,
      lotCode: extra.lotCode ?? null,
      movementId: extra.movementId ?? null,
    };
  };

  const recent = await tx.query(
    `select 1 from device_reads
      where device_id = $1 and value = $2 and decision = 'opened' and read_at > now() - make_interval(secs => $3)`,
    [device.id, value, REPEAT_SECONDS],
  );
  if (recent.rows.length > 0) return record('repeat', 'Lectura repetida: ya se registró hace instantes.');

  // El equipo de un sector (gimnasio, sauna) decide solo y no registra un ingreso al barrio.
  if (device.sector_id) {
    const sector = await decideSectorRead(tx, { ...device, sector_id: device.sector_id }, value);
    return record(sector.decision, sector.reason, sector);
  }

  const { rows: shifts } = await tx.query<{ id: string; user_id: string }>(
    'select id, user_id from shifts where guard_post_id = $1 and ended_at is null order by started_at desc limit 1',
    [device.guard_post_id],
  );
  const shift = shifts[0] ? { id: shifts[0].id, guardPostId: device.guard_post_id!, userId: shifts[0].user_id } : null;
  const method = METHOD[device.kind];

  if (device.direction === 'exit') {
    const stay = await openStayFor(tx, device.kind, value);
    const match = stay ? null : await findMatch(tx, communityId, device.kind, value);
    const who = stay
      ? { personId: stay.person_id, fullName: stay.full_name, documentNumber: stay.document_number }
      : match?.who;
    if (!stay && !match?.resident) return record('guard', NOT_INSIDE);
    if (!shift) return record('no_shift', NO_SHIFT, { who });
    let movementId: string;
    let lotId: string;
    if (stay) {
      await lock(tx, `exit:${stay.origin_id}`);
      movementId = await insertExit(tx, communityId, stay, shift, shift.userId, method);
      lotId = stay.lot_id;
    } else {
      const m = match as Match;
      const { rows } = await tx.query<{ id: string }>(
        `with fresh as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                                category, person_id, full_name, document_number, lot_id, plate)
         select id, id, $1, 'exit', $2, $3, $4, $5, 'resident', $6, $7, $8, $9, $10 from fresh
         returning id`,
        [
          communityId,
          shift.id,
          shift.guardPostId,
          shift.userId,
          method,
          m.who.personId,
          m.who.fullName,
          m.who.documentNumber,
          m.lotId,
          m.plate,
        ],
      );
      movementId = rows[0].id;
      lotId = m.lotId;
    }
    const { rows: lots } = await tx.query<{ code: string }>('select code from lots where id = $1', [lotId]);
    await writeAudit(tx, {
      actorUserId: null,
      communityId,
      action: 'movement.exit',
      entity: 'movement',
      entityId: movementId,
      detail: { deviceId: device.id, method, ...(options.simulated ? { simulated: true } : {}) },
    });
    return record('opened', `Salida de ${who?.fullName}`, { who, lotId, lotCode: lots[0]?.code, movementId });
  }

  const match = await findMatch(tx, communityId, device.kind, value);
  const plateRead = device.kind === 'plate_camera' ? value : (match?.plate ?? null);
  const block = await activeBlockFor(
    tx,
    match?.who ?? {
      personId: null,
      fullName: '',
      documentNumber: device.kind === 'face_terminal' ? value : null,
    },
    plateRead,
  );
  if (block) {
    await writeAudit(tx, {
      actorUserId: null,
      communityId,
      action: 'block.hit',
      entity: 'block',
      entityId: block.id,
      detail: { blockId: block.id, deviceId: device.id, value, lotId: match?.lotId ?? null },
    });
    return record('refused', `Tiene prohibido el ingreso: ${block.reason}.`, {
      who: match?.who,
      lotId: match?.lotId,
      lotCode: match?.lotCode,
    });
  }
  if (!match) return record('guard', NOT_FOUND);
  if (!shift) return record('no_shift', NO_SHIFT, { who: match.who, lotId: match.lotId, lotCode: match.lotCode });

  await lock(tx, identityKey(communityId, match.who));
  if (!match.resident) {
    const open = await openStayOf(tx, match.who);
    if (open) await insertExit(tx, communityId, open, shift, shift.userId, 'regularization');
  }
  const maxStay = await stayLimit(tx, communityId, match.category);
  const curfew = await curfewAt(tx, communityId, match.category, match.who.personId, match.lotId, {
    authorizationId: match.authorizationId,
  });
  const { rows } = await tx.query<{ id: string }>(
    `with fresh as (select gen_random_uuid() as id)
     insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                            category, person_id, full_name, document_number, lot_id, plate, companions, basis,
                            max_stay_minutes, authorization_id, work_worker_id, curfew_at)
     select id, id, $1, 'entry', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, $12, $13, $14, $15, $16 from fresh
     returning id`,
    [
      communityId,
      shift.id,
      shift.guardPostId,
      shift.userId,
      method,
      match.category,
      match.who.personId,
      match.who.fullName,
      match.who.documentNumber,
      match.lotId,
      plateRead,
      match.basis,
      maxStay,
      match.authorizationId,
      match.workerId,
      curfew,
    ],
  );
  const movementId = rows[0].id;
  await writeAudit(tx, {
    actorUserId: null,
    communityId,
    action: 'movement.entry',
    entity: 'movement',
    entityId: movementId,
    detail: {
      deviceId: device.id,
      method,
      lotId: match.lotId,
      category: match.category,
      basis: match.basis,
      ...(match.authorizationId ? { authorizationId: match.authorizationId } : {}),
      ...(match.workerId ? { workerId: match.workerId } : {}),
      ...(options.simulated ? { simulated: true } : {}),
    },
  });
  return record('opened', match.reason, { who: match.who, lotId: match.lotId, lotCode: match.lotCode, movementId });
}
