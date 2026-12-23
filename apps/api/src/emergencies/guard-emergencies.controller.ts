import { Body, ConflictException, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { PushService } from '../push/push.service';
import { requireOpenShift } from '../guard/guard-data';
import { EMERGENCY_SELECT, EmergencyView, emergencyById, lockOpenEmergency } from './emergency-data';

const closeSchema = z
  .object({
    outcome: z.enum(['attended', 'false_alarm']),
    notes: z.string().trim().min(1, 'Contá qué pasó').max(1000),
  })
  .strict();

/**
 * Emergencias, del lado de la guardia: las ve todo el puesto, una persona de turno la toma ("voy
 * en camino") y la cierra contando qué pasó.
 */
@Controller('communities/:communityId/guard/emergencies')
export class GuardEmergenciesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  /** Las que no están cerradas, la más vieja primero. */
  @Get()
  async open(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'emergencies.respond', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<EmergencyView>(`${EMERGENCY_SELECT} where c.id is null order by e.created_at, e.id`);
      return rows;
    });
  }

  @Post(':emergencyId/acknowledge')
  async acknowledge(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('emergencyId', ParseUUIDPipe) emergencyId: string,
  ) {
    await this.access.assert(user, 'emergencies.respond', communityId);
    const taken = await this.db.withCommunity(communityId, async (tx) => {
      const emergency = await lockOpenEmergency(tx, emergencyId);
      const shift = await requireOpenShift(tx, user.id);
      if (emergency.attendedByName) throw new ConflictException(`Ya la está atendiendo ${emergency.attendedByName}.`);
      await tx.query(
        `insert into emergency_acknowledgements (community_id, emergency_id, user_id, user_name, shift_id)
         values ($1, $2, $3, $4, $5)`,
        [communityId, emergencyId, user.id, user.fullName, shift.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'emergency.acknowledge',
        entity: 'emergency',
        entityId: emergencyId,
        detail: { emergencyId, lotId: emergency.lotId, shiftId: shift.id },
      });
      const raisedBy = await tx.query<{ raised_by: string }>('select raised_by from emergencies where id = $1', [emergencyId]);
      return { view: (await emergencyById(tx, emergencyId)) as EmergencyView, raisedBy: raisedBy.rows[0].raised_by };
    });
    // Quien avisó se entera en el teléfono, aunque no tenga el portal abierto.
    this.push.notify([taken.raisedBy], {
      title: 'La guardia va en camino',
      body: `Tomaron tu aviso de emergencia en la UF ${taken.view.lotCode}.`,
      url: `/b/${communityId}/emergencia`,
      tag: `emergencia-${emergencyId}`,
    });
    return taken.view;
  }

  @Post(':emergencyId/close')
  async close(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('emergencyId', ParseUUIDPipe) emergencyId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'emergencies.respond', communityId);
    const input = parseBody(closeSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const emergency = await lockOpenEmergency(tx, emergencyId);
      await requireOpenShift(tx, user.id);
      if (emergency.state === 'open') {
        throw new ConflictException('Primero tomala: así el vecino sabe que alguien va.');
      }
      await tx.query(
        `insert into emergency_closures (community_id, emergency_id, closed_by, closed_by_name, outcome, notes)
         values ($1, $2, $3, $4, $5, $6)`,
        [communityId, emergencyId, user.id, user.fullName, input.outcome, input.notes],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'emergency.close',
        entity: 'emergency',
        entityId: emergencyId,
        detail: { emergencyId, lotId: emergency.lotId, outcome: input.outcome },
      });
      return emergencyById(tx, emergencyId);
    });
  }
}
