import { Database, Tx } from '../db/database';
import { Action, Role, adjustmentsOf, communityRolesWith } from './permissions';

/** Los roles del barrio que tienen alguna de esas acciones, con los permisos que ajustó el barrio. */
export async function rolesWith(db: Database | Tx, communityId: string, actions: readonly Action[]): Promise<Role[]> {
  const { rows } = await db.query<{ permissions: unknown }>(
    "select settings->'permissions' as permissions from communities where id = $1",
    [communityId],
  );
  const adjustments = adjustmentsOf(rows[0]?.permissions);
  const roles = new Set(actions.flatMap((action) => communityRolesWith(action, adjustments)));
  return [...roles];
}
