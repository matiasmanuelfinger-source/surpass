import { ConflictException, NotFoundException } from '@nestjs/common';
import { Tx } from '../db/database';

export const EMERGENCY_KINDS = ['medical', 'security', 'fire', 'other'] as const;

export interface EmergencyView {
  id: string;
  lotId: string;
  lotCode: string;
  kind: (typeof EMERGENCY_KINDS)[number];
  note: string | null;
  raisedByName: string;
  raisedByPhone: string | null;
  createdAt: string;
  state: 'open' | 'attending' | 'closed';
  attendedByName: string | null;
  attendedAt: string | null;
  closedByName: string | null;
  closedAt: string | null;
  outcome: 'attended' | 'false_alarm' | 'cancelled' | null;
  closingNotes: string | null;
}

/** Emergencia con su estado, que sale de quién la tomó y de cómo se cerró. */
export const EMERGENCY_SELECT = `
  select e.id, e.lot_id as "lotId", l.code as "lotCode", e.kind, e.note, e.raised_by_name as "raisedByName",
         p.phone as "raisedByPhone", e.created_at as "createdAt",
         case when c.id is not null then 'closed' when a.id is not null then 'attending' else 'open' end as state,
         a.user_name as "attendedByName", a.created_at as "attendedAt",
         c.closed_by_name as "closedByName", c.created_at as "closedAt", c.outcome, c.notes as "closingNotes"
    from emergencies e
    join lots l on l.id = e.lot_id
    join persons p on p.id = e.raised_by_person_id
    left join emergency_acknowledgements a on a.emergency_id = e.id
    left join emergency_closures c on c.emergency_id = e.id`;

/** Espera a que nadie más esté tocando lo mismo: dos avisos o dos guardias a la vez se ordenan acá. */
export async function serialize(tx: Tx, key: string): Promise<void> {
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`emergency:${key}`]);
}

export async function emergencyById(tx: Tx, id: string): Promise<EmergencyView | null> {
  const { rows } = await tx.query<EmergencyView>(`${EMERGENCY_SELECT} where e.id = $1`, [id]);
  return rows[0] ?? null;
}

/** La emergencia, ya ordenada respecto de cualquier otro cambio sobre ella, y todavía sin cerrar. */
export async function lockOpenEmergency(tx: Tx, id: string): Promise<EmergencyView> {
  await serialize(tx, id);
  const emergency = await emergencyById(tx, id);
  if (!emergency) throw new NotFoundException('La emergencia no existe.');
  if (emergency.state === 'closed') throw new ConflictException('Esta emergencia ya está cerrada.');
  return emergency;
}
