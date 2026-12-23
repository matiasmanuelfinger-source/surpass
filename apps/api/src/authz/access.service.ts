import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthUser } from '../auth/current-user';
import { Database } from '../db/database';
import { Action, Target, adjustmentsOf, can } from './permissions';

@Injectable()
export class AccessService {
  constructor(private readonly db: Database) {}

  /** Barrio de destino con su organización. 404 si no existe. */
  async target(communityId: string): Promise<Target> {
    const { rows } = await this.db.query<{ organization_id: string | null; permissions: unknown }>(
      "select organization_id, settings->'permissions' as permissions from communities where id = $1",
      [communityId],
    );
    if (!rows[0]) throw new NotFoundException('El barrio no existe');
    // Lo que el barrio ajustó a su personal y su guardia rige desde este pedido.
    return { communityId, organizationId: rows[0].organization_id, adjustments: adjustmentsOf(rows[0].permissions) };
  }

  assertPlatform(user: AuthUser, action: Action): void {
    if (!can(user.assignments, action)) throw new ForbiddenException('No tenés permiso para esta acción');
  }

  /** Exige al menos una de las acciones sobre el barrio. Devuelve cuáles tiene el usuario. */
  async assertAny(user: AuthUser, actions: Action[], communityId: string): Promise<Set<Action>> {
    const target = await this.target(communityId);
    const granted = new Set(actions.filter((a) => can(user.assignments, a, target)));
    if (granted.size === 0) throw new ForbiddenException('No tenés permiso para esta acción en este barrio');
    return granted;
  }

  /** ¿El usuario tiene la acción sobre el barrio? No lanza error: sirve para permisos que suman a otro. */
  async has(user: AuthUser, action: Action, communityId: string): Promise<boolean> {
    return can(user.assignments, action, await this.target(communityId));
  }

  async assert(user: AuthUser, action: Action, communityId: string): Promise<void> {
    await this.assertAny(user, [action], communityId);
  }
}
