import { ConflictException, NotFoundException } from '@nestjs/common';
import { Tx } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';

const LOCAL_NOW = `(now() at time zone '${TIME_ZONE}')`;

/** Estado de una obra según sus fechas, en hora de Argentina. */
export const workState = (w: string) => `case
    when ${w}.closed_at is not null then 'closed'
    when ${TODAY} < ${w}.valid_from then 'upcoming'
    when ${TODAY} > ${w}.valid_until then 'ended'
    else 'active' end`;

/**
 * Si un obrero puede entrar ahora: la obra rige, su seguro está al día y es día y hora de trabajo.
 * El orden importa: se informa el primer motivo que lo frena.
 */
export const workerState = (w: string, k: string) => `case
    when ${w}.closed_at is not null then 'closed'
    when ${TODAY} < ${w}.valid_from then 'upcoming'
    when ${TODAY} > ${w}.valid_until then 'ended'
    when ${k}.insurance_until < ${TODAY} then 'insurance_expired'
    when not (extract(isodow from ${LOCAL_NOW})::smallint = any(${w}.weekdays)) then 'out_of_schedule'
    when date_trunc('minute', ${LOCAL_NOW}::time) not between ${w}.time_from and ${w}.time_until then 'out_of_schedule'
    else 'valid' end`;

export type WorkerState = 'valid' | 'upcoming' | 'ended' | 'closed' | 'insurance_expired' | 'out_of_schedule';

/** Obrero tal como lo ve el puesto al buscarlo. */
export const GUARD_WORKER_SELECT = `
  select k.id as "workerId", k.full_name as "fullName", k.document_number as "documentNumber",
         to_char(k.insurance_until, 'YYYY-MM-DD') as "insuranceUntil",
         w.id as "workId", w.lot_id as "lotId", l.code as "lotCode", w.description, w.contractor,
         w.weekdays, to_char(w.time_from, 'HH24:MI') as "timeFrom", to_char(w.time_until, 'HH24:MI') as "timeUntil",
         to_char(w.valid_until, 'YYYY-MM-DD') as "validUntil",
         ${workerState('w', 'k')} as state
    from work_workers k
    join works w on w.id = k.work_id
    join lots l on l.id = w.lot_id`;

const DAY_NAMES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

/** [1,2,3,4,5] se lee "de lunes a viernes"; [1,3,5], "lunes, miércoles y viernes". */
export function weekdaysText(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 7) return 'todos los días';
  const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (consecutive && sorted.length > 2) return `de ${DAY_NAMES[sorted[0] - 1]} a ${DAY_NAMES[sorted.at(-1)! - 1]}`;
  const names = sorted.map((d) => DAY_NAMES[d - 1]);
  return names.length === 1 ? `los ${names[0]}` : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
}

const dayText = (iso: string) => iso.split('-').reverse().join('/');

interface WorkerRow {
  workerId: string;
  fullName: string;
  documentNumber: string;
  insuranceUntil: string;
  lotId: string;
  lotCode: string;
  weekdays: number[];
  timeFrom: string;
  timeUntil: string;
  validUntil: string;
  validFrom: string;
  removed: boolean;
  state: WorkerState;
}

/**
 * El obrero con el que se quiere registrar un ingreso, si hoy puede entrar a esa UF con ese
 * documento. Si no, el motivo, para que el guardia lo lea tal cual.
 */
export async function usableWorker(
  tx: Tx,
  workerId: string,
  lotId: string,
  documentNumber: string | null,
): Promise<{ id: string }> {
  const { rows } = await tx.query<WorkerRow>(
    `select k.id as "workerId", k.full_name as "fullName", k.document_number as "documentNumber",
            to_char(k.insurance_until, 'YYYY-MM-DD') as "insuranceUntil", w.lot_id as "lotId", l.code as "lotCode",
            w.weekdays, to_char(w.time_from, 'HH24:MI') as "timeFrom", to_char(w.time_until, 'HH24:MI') as "timeUntil",
            to_char(w.valid_from, 'YYYY-MM-DD') as "validFrom", to_char(w.valid_until, 'YYYY-MM-DD') as "validUntil",
            k.removed_at is not null as removed, ${workerState('w', 'k')} as state
       from work_workers k join works w on w.id = k.work_id join lots l on l.id = w.lot_id
      where k.id = $1`,
    [workerId],
  );
  const worker = rows[0];
  const refuse = (message: string) => new ConflictException({ code: 'work_refused', message });
  if (!worker) throw new NotFoundException('Esa persona no figura en ninguna obra de este barrio.');
  if (worker.removed) throw refuse('Esa persona ya no figura en la obra.');
  if (worker.state === 'closed') throw refuse('La obra está terminada: no entra nadie más.');
  if (worker.lotId !== lotId) throw refuse(`Esa obra es de la UF ${worker.lotCode}.`);
  if (documentNumber !== worker.documentNumber) {
    throw refuse('El documento no coincide con el de la persona cargada en la obra.');
  }
  switch (worker.state) {
    case 'upcoming':
      throw refuse(`La obra empieza el ${dayText(worker.validFrom)}.`);
    case 'ended':
      throw refuse(`La obra venció el ${dayText(worker.validUntil)}. La administración tiene que extender el plazo.`);
    case 'insurance_expired':
      throw refuse(
        `El seguro de ${worker.fullName} venció el ${dayText(worker.insuranceUntil)}. No puede entrar hasta que la administración cargue el nuevo.`,
      );
    case 'out_of_schedule': {
      const { rows: today } = await tx.query<{ day: number }>(`select extract(isodow from ${LOCAL_NOW})::int as day`);
      if (!worker.weekdays.includes(today[0].day)) {
        throw refuse(
          `Hoy no es día de obra. Trabajan ${weekdaysText(worker.weekdays)} de ${worker.timeFrom} a ${worker.timeUntil}.`,
        );
      }
      throw refuse(`Fuera del horario de la obra: se trabaja de ${worker.timeFrom} a ${worker.timeUntil}.`);
    }
  }
  return { id: worker.workerId };
}
