import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Database } from '../db/database';
import { EVENT_SELECT, GUARD_EVENT_WINDOW } from './event-data';

/** Eventos del lado del puesto: los del día con su lista, para saber a quién se espera. */
@Controller('communities/:communityId/guard/events')
export class GuardEventsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async today(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${EVENT_SELECT} where ${GUARD_EVENT_WINDOW('e')} order by e.starts_at, e.id`);
      return rows;
    });
  }
}
