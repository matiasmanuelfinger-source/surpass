import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { lock } from '../guard/visit-data';
import { isoDate } from '../registry/registry.controller';
import { local, myLots, requireAmenity, slotTaken, slotTimes } from './booking-rules';

const halfHour = z
  .string()
  .regex(/^([01]\d|2[0-3]):(00|30)$/, 'Elegí horarios en punto o y media.');
const joinSchema = z
  .object({ lotId: z.string().uuid(), date: isoDate, from: halfHour, until: halfHour })
  .strict()
  .refine((v) => v.until > v.from, { message: 'La hora de fin tiene que ser después de la de inicio.', path: ['until'] });

/**
 * Lugar en la lista y estado de cada anotado: esperando (con su lugar entre los que esperan ese
 * espacio), con la reserva que le tocó, o fuera de la lista.
 */
const WAITLIST_SELECT = `
  select w.id, w.amenity_id as "amenityId", a.name as "amenityName", w.lot_id as "lotId", l.code as "lotCode",
         ${local('w.starts_at', 'YYYY-MM-DD')} as date, ${local('w.starts_at', 'HH24:MI')} as "from",
         ${local('w.ends_at', 'HH24:MI')} as until, w.joined_by_name as "joinedByName", w.created_at as "createdAt",
         w.booking_id as "bookingId",
         case when w.booking_id is not null then 'booked' when w.left_at is not null then 'left'
              when w.starts_at <= now() then 'expired' else 'waiting' end as state,
         case when w.booking_id is null and w.left_at is null and w.starts_at > now() then (
           select count(*)::int from amenity_waitlist o
            where o.amenity_id = w.amenity_id and o.booking_id is null and o.left_at is null
              and o.starts_at > now() and (o.created_at, o.id) <= (w.created_at, w.id)) end as position
    from amenity_waitlist w
    join amenities a on a.id = w.amenity_id
    join lots l on l.id = w.lot_id`;

/**
 * Lista de espera de los espacios comunes. Un residente vigente se anota a un horario ocupado;
 * si la reserva que lo ocupa se cancela o se rechaza, el horario le llega solo (`offerFreedSlot`).
 */
@Controller('communities/:communityId')
export class WaitlistController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Post('amenities/:amenityId/waitlist')
  @HttpCode(201)
  async join(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('amenityId', ParseUUIDPipe) amenityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'amenities.book', communityId);
    const input = parseBody(joinSchema, body);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const amenity = await requireAmenity(tx, amenityId);
        const link = await residentLink(tx, user.id, input.lotId);
        if (!link) throw new ForbiddenException('Solo se anota un residente vigente de esa UF.');
        const times = await slotTimes(tx, amenity, input);
        await lock(tx, `amenity:${amenityId}`);
        if (!(await slotTaken(tx, amenityId, times.startsAt, times.endsAt))) {
          throw new ConflictException('Ese horario está libre: reservalo directamente.');
        }
        const { rows } = await tx.query<{ id: string }>(
          `insert into amenity_waitlist (community_id, amenity_id, lot_id, starts_at, ends_at, joined_by,
                                         joined_by_person_id, joined_by_name)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          [communityId, amenityId, input.lotId, times.startsAt, times.endsAt, user.id, link.personId, link.fullName],
        );
        const id = rows[0].id;
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'waitlist.join',
          entity: 'amenity',
          entityId: amenityId,
          detail: { waitlistId: id, amenityId, lotId: input.lotId, date: input.date, from: input.from, until: input.until },
        });
        return entryById(tx, id);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
        throw new ConflictException('Ya estás en la lista de espera de ese horario.');
      }
      throw err;
    }
  }

  /** Lo que esperan las UF de quien pregunta: lo que sigue y lo de los últimos 30 días. */
  @Get('waitlist/mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'amenities.book', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${WAITLIST_SELECT}
          where w.lot_id in (${myLots('$1')}) and w.ends_at > now() - interval '30 days'
          order by w.created_at, w.id limit 100`,
        [user.id],
      );
      return rows;
    });
  }

  /** Quiénes esperan, para la administración: los horarios que todavía no pasaron. */
  @Get('waitlist')
  async all(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'amenities.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${WAITLIST_SELECT}
          where w.booking_id is null and w.left_at is null and w.starts_at > now()
          order by w.starts_at, w.created_at limit 300`,
      );
      return rows;
    });
  }

  @Post('waitlist/:waitlistId/leave')
  @HttpCode(201)
  async leave(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('waitlistId', ParseUUIDPipe) waitlistId: string,
  ) {
    await this.access.assert(user, 'amenities.book', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ amenityId: string; lotId: string; done: boolean }>(
        `select amenity_id as "amenityId", lot_id as "lotId", (left_at is not null or booking_id is not null) as done
           from amenity_waitlist where id = $1 for update`,
        [waitlistId],
      );
      const entry = rows[0];
      if (!entry) throw new NotFoundException('Esa anotación no existe en este barrio.');
      if (!(await residentLink(tx, user.id, entry.lotId))) {
        throw new ForbiddenException('Solo la saca un residente vigente de esa UF.');
      }
      if (entry.done) throw new ConflictException('Ya no estás esperando ese horario.');
      await tx.query('update amenity_waitlist set left_at = now(), left_by = $2 where id = $1', [waitlistId, user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'waitlist.leave',
        entity: 'amenity',
        entityId: entry.amenityId,
        detail: { waitlistId, amenityId: entry.amenityId, lotId: entry.lotId },
      });
      return entryById(tx, waitlistId);
    });
  }
}

async function entryById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${WAITLIST_SELECT} where w.id = $1`, [id]);
  return rows[0];
}
