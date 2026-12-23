import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { EMERGENCY_LABEL, PushService } from '../push/push.service';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { EMERGENCY_KINDS, EMERGENCY_SELECT, EmergencyView, emergencyById, lockOpenEmergency, serialize } from './emergency-data';

const raiseSchema = z
  .object({
    lotId: z.string().uuid(),
    kind: z.enum(EMERGENCY_KINDS),
    note: optionalText(300),
  })
  .strict();

/**
 * Botón de emergencias, del lado del residente: avisar, ver cómo sigue y cancelar si fue sin
 * querer. La administración y el jefe de seguridad leen el historial.
 */
@Controller('communities/:communityId/emergencies')
export class EmergenciesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  /**
   * Avisa una emergencia en su UF. Si la UF ya tiene una sin cerrar, no se crea otra: se devuelve
   * esa, para que apretar dos veces (o dos personas de la casa a la vez) no duplique el aviso.
   */
  @Post()
  @HttpCode(201)
  async raise(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.access.assert(user, 'emergencies.raise', communityId);
    const input = parseBody(raiseSchema, body);
    const raised = await this.db.withCommunity(communityId, async (tx) => {
      const link = await residentLink(tx, user.id, input.lotId);
      if (!link) throw new ForbiddenException('Solo avisa un residente vigente de esa UF.');
      await serialize(tx, input.lotId);
      const open = await tx.query<EmergencyView>(
        `${EMERGENCY_SELECT} where e.lot_id = $1 and c.id is null order by e.created_at limit 1`,
        [input.lotId],
      );
      if (open.rows[0]) {
        res.status(200);
        return { view: { ...open.rows[0], repeated: true }, pushTo: [] as string[] };
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into emergencies (community_id, lot_id, kind, note, raised_by, raised_by_person_id, raised_by_name)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [communityId, input.lotId, input.kind, input.note, user.id, link.personId, link.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'emergency.raise',
        entity: 'emergency',
        entityId: rows[0].id,
        detail: { emergencyId: rows[0].id, lotId: input.lotId, kind: input.kind },
      });
      // La guardia de turno del barrio recibe el aviso en el teléfono.
      const onDuty = await tx.query<{ user_id: string }>('select distinct user_id from shifts where ended_at is null');
      return {
        view: { ...((await emergencyById(tx, rows[0].id)) as EmergencyView), repeated: false },
        pushTo: onDuty.rows.map((r) => r.user_id),
      };
    });
    if (raised.pushTo.length > 0) {
      const e = raised.view;
      this.push.notify(raised.pushTo, {
        title: `Emergencia en la UF ${e.lotCode}`,
        body: `${EMERGENCY_LABEL[e.kind] ?? e.kind}. Avisó ${e.raisedByName}.`,
        url: `/b/${communityId}/guardia`,
        tag: `emergencia-${e.id}`,
      });
    }
    return raised.view;
  }

  /** Las emergencias de sus UF: primero las que siguen abiertas, después las de la última semana. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'emergencies.raise', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<EmergencyView>(
        `${EMERGENCY_SELECT}
          where e.lot_id in (select k.lot_id from persons p join lot_links k on k.person_id = p.id
                              where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
            and (c.id is null or e.created_at > now() - interval '7 days')
          order by (c.id is null) desc, e.created_at desc limit 20`,
        [user.id, RESIDENT_KINDS],
      );
      return rows;
    });
  }

  /** Fue sin querer: cualquier residente de la UF la cancela mientras no esté cerrada. */
  @Post(':emergencyId/cancel')
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('emergencyId', ParseUUIDPipe) emergencyId: string,
  ) {
    await this.access.assert(user, 'emergencies.raise', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const emergency = await lockOpenEmergency(tx, emergencyId);
      const link = await residentLink(tx, user.id, emergency.lotId);
      if (!link) throw new ForbiddenException('Solo la cancela un residente vigente de esa UF.');
      await tx.query(
        `insert into emergency_closures (community_id, emergency_id, closed_by, closed_by_name, outcome)
         values ($1, $2, $3, $4, 'cancelled')`,
        [communityId, emergencyId, user.id, link.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'emergency.cancel',
        entity: 'emergency',
        entityId: emergencyId,
        detail: { emergencyId, lotId: emergency.lotId },
      });
      return emergencyById(tx, emergencyId);
    });
  }

  /** Historial del barrio, para la administración y el jefe de seguridad. */
  @Get()
  async history(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'emergencies.view_all', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<EmergencyView>(`${EMERGENCY_SELECT} order by e.created_at desc, e.id limit 200`);
      return rows;
    });
  }
}
