import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { ACCESS_RULES, ACCESS_RULE_KEYS, AccessRuleKey, AccessRules, accessRulesOf, withAccessRules } from './access-rules';

const rulesSchema = z
  .object(
    Object.fromEntries(
      ACCESS_RULE_KEYS.map((key) => [
        key,
        z
          .number({ message: 'Tiene que ser un número' })
          .int('Tiene que ser un número entero')
          .min(ACCESS_RULES[key].min, `El mínimo es ${ACCESS_RULES[key].min}`)
          .max(ACCESS_RULES[key].max, `El máximo es ${ACCESS_RULES[key].max}`),
      ]),
    ) as Record<AccessRuleKey, z.ZodNumber>,
  )
  .strict();

const FACTORY = Object.fromEntries(ACCESS_RULE_KEYS.map((key) => [key, ACCESS_RULES[key].factory])) as AccessRules;
const LIMITS = Object.fromEntries(ACCESS_RULE_KEYS.map((key) => [key, { min: ACCESS_RULES[key].min, max: ACCESS_RULES[key].max }]));

const view = (rules: AccessRules) => ({ rules, factory: FACTORY, limits: LIMITS });

/**
 * Reglas de acceso del barrio: espera de la consulta a la UF, margen y largo de las invitaciones
 * y permanencias máximas. Las cambia quien configura el barrio y rigen desde el momento en que
 * se guardan, para lo que se registre de ahí en adelante.
 */
@Controller('communities/:communityId/access-rules')
export class AccessRulesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async read(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    const { rows } = await this.db.query<{ settings: unknown }>('select settings from communities where id = $1', [communityId]);
    return view(accessRulesOf(rows[0]?.settings));
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'community.configure', communityId);
    const rules = parseBody(rulesSchema, body);

    return this.db.withCommunity(communityId, async (tx) => {
      // Con la fila tomada, dos cambios a la vez no se pisan.
      const { rows } = await tx.query<{ settings: unknown }>('select settings from communities where id = $1 for update', [communityId]);
      const before = accessRulesOf(rows[0].settings);
      const changed = Object.fromEntries(
        ACCESS_RULE_KEYS.filter((key) => before[key] !== rules[key]).map((key) => [key, { from: before[key], to: rules[key] }]),
      );
      await tx.query('update communities set settings = $2 where id = $1', [communityId, JSON.stringify(withAccessRules(rows[0].settings, rules))]);
      if (Object.keys(changed).length > 0) {
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'community.rules_update',
          entity: 'community',
          entityId: communityId,
          detail: { changed },
        });
      }
      return view(rules);
    });
  }
}
