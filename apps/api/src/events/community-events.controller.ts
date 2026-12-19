import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import { checkPeriod, periodFields } from '../reports/period';
import { EVENT_SELECT } from './event-data';

/** Sin fechas, la administración ve lo que viene: de hoy a 30 días. */
export const DEFAULT_AHEAD_DAYS = 30;
/** Tope de eventos por pedido: un período razonable nunca llega. */
const MAX_EVENTS = 500;

const periodSchema = z.object(periodFields).strict().superRefine(checkPeriod);

/**
 * Eventos de todo el barrio para la administración, su personal y el jefe de seguridad: qué
 * festejos hay, de qué UF, quién los armó y cuántos invitados llegaron. Solo se leen; los arma y los
 * cambia el residente desde el portal.
 */
@Controller('communities/:communityId/events')
export class CommunityEventsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'events.view_all', communityId);
    const input = parseBody(periodSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows: period } = await tx.query<{ from: string; to: string }>(
        `select coalesce($1, to_char(${TODAY}, 'YYYY-MM-DD')) as "from",
                coalesce($2, to_char(${TODAY} + ${DEFAULT_AHEAD_DAYS}, 'YYYY-MM-DD')) as "to"`,
        [input.from ?? null, input.to ?? null],
      );
      const { from, to } = period[0];
      // El día de un evento es el de su comienzo, en hora de Argentina, como lo ve el residente.
      const { rows: events } = await tx.query(
        `${EVENT_SELECT}
          where (e.starts_at at time zone '${TIME_ZONE}')::date between $1::date and $2::date
          order by e.starts_at, e.id limit ${MAX_EVENTS}`,
        [from, to],
      );
      return { from, to, events };
    });
  }
}
