import { ConflictException, NotFoundException } from '@nestjs/common';
import { Tx } from '../db/database';
import { Shift } from '../guard/guard-data';

/** Hasta cuántos minutos después de la lectura la guardia la puede asistir. */
export const ASSIST_WINDOW_MINUTES = 15;

const METHOD = { plate_camera: 'plate', face_terminal: 'face', tag_reader: 'tag' } as const;

export interface AssistableRead {
  id: string;
  deviceId: string;
  value: string;
  kind: keyof typeof METHOD;
  method: (typeof METHOD)[keyof typeof METHOD];
}

/**
 * La lectura que la guardia asiste: de un equipo de su puesto, en el sentido del movimiento, que
 * quedó para la guardia, reciente y sin asistir. Se toma un candado por lectura para que dos
 * pedidos no la asistan a la vez.
 */
export async function assistableRead(
  tx: Tx,
  readId: string,
  shift: Shift,
  direction: 'entry' | 'exit',
): Promise<AssistableRead> {
  await tx.query("select pg_advisory_xact_lock(hashtextextended('assist:' || $1, 0))", [readId]);
  const { rows } = await tx.query<{
    id: string;
    device_id: string;
    value: string;
    decision: string;
    kind: keyof typeof METHOD;
    direction: string;
    guard_post_id: string | null;
    stale: boolean;
    assisted: boolean;
  }>(
    `select r.id, r.device_id, r.value, r.decision, d.kind, d.direction, d.guard_post_id,
            r.read_at < now() - make_interval(mins => $2) as stale,
            exists (select 1 from device_read_assists a where a.read_id = r.id) as assisted
       from device_reads r join devices d on d.id = r.device_id
      where r.id = $1`,
    [readId, ASSIST_WINDOW_MINUTES],
  );
  const read = rows[0];
  if (!read) throw new NotFoundException('Esa lectura no existe en este barrio.');
  if (read.guard_post_id !== shift.guardPostId) throw new ConflictException('Esa lectura es de un equipo de otro puesto.');
  if (read.direction !== direction) {
    throw new ConflictException(`Esa lectura es de un equipo de ${read.direction === 'entry' ? 'entrada' : 'salida'}.`);
  }
  if (read.assisted) throw new ConflictException('Esa lectura ya se atendió.');
  if (read.decision !== 'guard') throw new ConflictException('Esa lectura no queda para la guardia.');
  if (read.stale) {
    throw new ConflictException(
      `Esa lectura es de hace más de ${ASSIST_WINDOW_MINUTES} minutos: registrá el ${direction === 'entry' ? 'ingreso' : 'egreso'} sin ella.`,
    );
  }
  return { id: read.id, deviceId: read.device_id, value: read.value, kind: read.kind, method: METHOD[read.kind] };
}

/** Ata la lectura al movimiento y deja la orden de abrir la barrera del equipo. */
export async function completeAssist(
  tx: Tx,
  communityId: string,
  read: AssistableRead,
  movementId: string,
  userId: string,
): Promise<void> {
  await tx.query(
    'insert into device_read_assists (community_id, read_id, movement_id, user_id) values ($1, $2, $3, $4)',
    [communityId, read.id, movementId, userId],
  );
  await tx.query(
    'insert into device_commands (community_id, device_id, reason, read_id, requested_by) values ($1, $2, $3, $4, $5)',
    [communityId, read.deviceId, 'La guardia completó el movimiento desde la lectura', read.id, userId],
  );
}
