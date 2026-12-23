import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { ACTION_LABEL } from '../authz/action-labels';
import {
  Action,
  PermissionAdjustments,
  ROLES,
  Role,
  adjustableActions,
  adjustmentsOf,
  factoryGrants,
} from '../authz/permissions';
import { parseBody } from '../common/http';
import { Database } from '../db/database';

const ADJUSTABLE_ROLES = ROLES.filter((role) => adjustableActions(role).length > 0);

const saveSchema = z
  .object({
    roles: z.record(
      z.string(),
      z.object({ granted: z.array(z.string()).max(60), revoked: z.array(z.string()).max(60) }).strict(),
    ),
  })
  .strict();

const NOT_ADJUSTABLE = 'Esa acción no se puede ajustar para ese rol.';

/** Lo que cada rol ajustable puede hacer en el barrio, acción por acción. */
function view(adjustments: PermissionAdjustments) {
  return {
    roles: ADJUSTABLE_ROLES.map((role) => ({
      role,
      actions: adjustableActions(role).map((action) => {
        const factory = factoryGrants(role).includes(action);
        const own = adjustments[role];
        const allowed = factory ? !own?.revoked.includes(action) : (own?.granted.includes(action) ?? false);
        return { action, factory, allowed };
      }),
    })),
    labels: ACTION_LABEL,
  };
}

/**
 * Permisos del barrio: la administración ajusta lo que hace cada rol de su personal y de su
 * guardia. Rigen desde el próximo pedido de cada persona. Se guardan en `communities.settings` y
 * se leen solo con `adjustmentsOf`, que descarta lo que no se puede ajustar.
 */
@Controller('communities/:communityId/permissions')
export class CommunityPermissionsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async read(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    const { rows } = await this.db.query<{ permissions: unknown }>(
      "select settings->'permissions' as permissions from communities where id = $1",
      [communityId],
    );
    return view(adjustmentsOf(rows[0]?.permissions));
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'community.configure', communityId);
    const { roles } = parseBody(saveSchema, body);
    const next: PermissionAdjustments = {};
    for (const [role, { granted, revoked }] of Object.entries(roles)) {
      if (!ADJUSTABLE_ROLES.includes(role as Role)) throw new BadRequestException(NOT_ADJUSTABLE);
      const allowed = adjustableActions(role as Role);
      const factory = factoryGrants(role as Role);
      if (granted.some((a) => !allowed.includes(a as Action) || factory.includes(a as Action))) {
        throw new BadRequestException(NOT_ADJUSTABLE);
      }
      if (revoked.some((a) => !allowed.includes(a as Action) || !factory.includes(a as Action))) {
        throw new BadRequestException(NOT_ADJUSTABLE);
      }
      if (granted.length > 0 || revoked.length > 0) {
        next[role as Role] = {
          granted: allowed.filter((a) => granted.includes(a)),
          revoked: allowed.filter((a) => revoked.includes(a)),
        };
      }
    }

    return this.db.withCommunity(communityId, async (tx) => {
      // Con la fila tomada, dos cambios a la vez no se pisan.
      const { rows } = await tx.query<{ permissions: unknown }>(
        "select settings->'permissions' as permissions from communities where id = $1 for update",
        [communityId],
      );
      const before = adjustmentsOf(rows[0].permissions);
      await tx.query("update communities set settings = jsonb_set(settings, '{permissions}', $2::jsonb) where id = $1", [
        communityId,
        JSON.stringify(next),
      ]);
      // Un registro por rol que cambió, con cómo quedó.
      for (const role of ADJUSTABLE_ROLES) {
        const was = before[role] ?? { granted: [], revoked: [] };
        const now = next[role] ?? { granted: [], revoked: [] };
        if (JSON.stringify(was) === JSON.stringify(now)) continue;
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'community.permissions_update',
          entity: 'community',
          entityId: communityId,
          detail: { role, granted: now.granted, revoked: now.revoked },
        });
      }
      return view(next);
    });
  }
}
