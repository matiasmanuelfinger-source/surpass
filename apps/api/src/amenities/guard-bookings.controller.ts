import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { bookingConfirmed } from './booking-rules';
import { Database } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';

const local = (column: string, format: string) => `to_char(${column} at time zone '${TIME_ZONE}', '${format}')`;

export type GuardBookingState = 'upcoming' | 'in_use' | 'ended';

/** Lo que el puesto ve de una reserva. Sin motivos ni datos de contacto. */
export const GUARD_BOOKING_SELECT = `
  select b.id, a.name as "amenityName", l.code as "lotCode",
         ${local('b.starts_at', 'HH24:MI')} as "from", ${local('b.ends_at', 'HH24:MI')} as until,
         b.starts_at as "startsAt", b.ends_at as "endsAt", b.booked_by_name as "bookedByName", b.note,
         case when now() < b.starts_at then 'upcoming' when now() < b.ends_at then 'in_use' else 'ended' end as state
    from amenity_bookings b
    join amenities a on a.id = b.amenity_id
    join lots l on l.id = b.lot_id`;

/**
 * Reservas del día del lado del puesto: qué espacio, para qué UF, a qué hora y si ya está en uso,
 * para saber a quién se espera en el SUM o en la cancha. Las canceladas no se muestran, y la guardia
 * no ve el motivo de nada: solo lo que necesita en la portería.
 */
@Controller('communities/:communityId/guard/bookings')
export class GuardBookingsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async today(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      // Las de hoy en hora de Argentina y, por si cruza la medianoche, la que está en uso ahora.
      const { rows } = await tx.query(
        `${GUARD_BOOKING_SELECT}
          where ${bookingConfirmed('b')}
            and ((b.starts_at at time zone '${TIME_ZONE}')::date = ${TODAY}
                 or now() between b.starts_at and b.ends_at)
          order by b.starts_at, a.name, b.id`,
      );
      return rows;
    });
  }
}
