import {
  BadRequestException,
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
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { optionalText } from '../common/fields';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, TIME_ZONE, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { isoDate } from '../registry/registry.controller';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');
const halfHour = time.refine((v) => v.endsWith(':00') || v.endsWith(':30'), 'Elegí horarios en punto o y media.');

const settings = {
  description: optionalText(300),
  opensAt: time,
  closesAt: time,
  maxHours: z.number().int().min(1).max(24).default(4),
  advanceDays: z.number().int().min(1).max(90).default(30),
  maxUpcomingPerLot: z.number().int().min(1).max(10).default(2),
};
const opensBeforeClosing = {
  check: (v: { opensAt: string; closesAt: string }) => v.closesAt > v.opensAt,
  params: { message: 'El cierre tiene que ser después de la apertura.', path: ['closesAt'] },
};

const createSchema = z
  .object({ name: z.string().trim().min(1, 'Escribí el nombre del espacio.').max(80), ...settings })
  .strict()
  .refine(opensBeforeClosing.check, opensBeforeClosing.params);
const updateSchema = z.object(settings).strict().refine(opensBeforeClosing.check, opensBeforeClosing.params);

const bookSchema = z
  .object({
    lotId: z.string().uuid(),
    date: isoDate,
    from: halfHour,
    until: halfHour,
    note: optionalText(200),
  })
  .strict()
  .refine((v) => v.until > v.from, {
    message: 'La hora de fin tiene que ser después de la de inicio.',
    path: ['until'],
  });

const cancelSchema = z.object({ reason: optionalText(300) }).strict();
const daySchema = z.object({ date: isoDate }).strict();

const AMENITY_SELECT = `
  select a.id, a.name, a.description, to_char(a.opens_at, 'HH24:MI') as "opensAt",
         to_char(a.closes_at, 'HH24:MI') as "closesAt", a.max_hours as "maxHours", a.advance_days as "advanceDays",
         a.max_upcoming_per_lot as "maxUpcomingPerLot", a.retired_at as "retiredAt"
    from amenities a`;

const local = (column: string, format: string) => `to_char(${column} at time zone '${TIME_ZONE}', '${format}')`;

const BOOKING_SELECT = `
  select b.id, b.amenity_id as "amenityId", a.name as "amenityName", b.lot_id as "lotId", l.code as "lotCode",
         ${local('b.starts_at', 'YYYY-MM-DD')} as date, ${local('b.starts_at', 'HH24:MI')} as "from",
         ${local('b.ends_at', 'HH24:MI')} as until, b.starts_at as "startsAt", b.ends_at as "endsAt", b.note,
         b.booked_by_name as "bookedByName", b.created_at as "createdAt", b.cancelled_at as "cancelledAt",
         b.cancelled_by_name as "cancelledByName", b.cancel_reason as "cancelReason",
         (select e.title from events e where e.booking_id = b.id and e.cancelled_at is null) as "eventTitle"
    from amenity_bookings b
    join amenities a on a.id = b.amenity_id
    join lots l on l.id = b.lot_id`;

/** Las UF donde la persona es residente vigente hoy. */
const myLots = (userParam: string) => `
  select k.lot_id from persons r join lot_links k on k.person_id = r.id
   where r.user_id = ${userParam} and k.kind = any('{${RESIDENT_KINDS.join(',')}}'::text[]) and ${linkIsCurrent('k')}`;

interface AmenityRow {
  id: string;
  name: string;
  opensAt: string;
  closesAt: string;
  maxHours: number;
  advanceDays: number;
  maxUpcomingPerLot: number;
  retiredAt: string | null;
}

/** Código de PostgreSQL cuando una fila choca con una restricción de exclusión. */
const PG_EXCLUSION_VIOLATION = '23P01';

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hoursText = (n: number) => (n === 1 ? '1 hora seguida' : `${n} horas seguidas`);

/**
 * Reservas de espacios comunes. La administración arma los espacios (horario, largo máximo,
 * anticipación y tope de reservas por UF); un residente vigente reserva para su UF.
 */
@Controller('communities/:communityId')
export class AmenitiesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('amenities')
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    const granted = await this.access.assertAny(user, ['amenities.manage', 'amenities.book'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const where = granted.has('amenities.manage') ? '' : 'where a.retired_at is null';
      const { rows } = await tx.query<AmenityRow>(
        `${AMENITY_SELECT} ${where} order by a.retired_at nulls first, a.name`,
      );
      return rows;
    });
  }

  @Post('amenities')
  @HttpCode(201)
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'amenities.manage', communityId);
    const input = parseBody(createSchema, body);
    return this.unique(() =>
      this.db.withCommunity(communityId, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `insert into amenities (community_id, name, description, opens_at, closes_at, max_hours, advance_days,
                                  max_upcoming_per_lot, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
          [
            communityId,
            input.name,
            input.description,
            input.opensAt,
            input.closesAt,
            input.maxHours,
            input.advanceDays,
            input.maxUpcomingPerLot,
            user.id,
          ],
        );
        await this.audit(tx, user, communityId, 'amenity.create', rows[0].id, { name: input.name });
        return amenityById(tx, rows[0].id);
      }),
    );
  }

  @Post('amenities/:amenityId')
  @HttpCode(201)
  async update(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('amenityId', ParseUUIDPipe) amenityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'amenities.manage', communityId);
    const input = parseBody(updateSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireAmenity(tx, amenityId);
      await tx.query(
        `update amenities set description = $2, opens_at = $3, closes_at = $4, max_hours = $5, advance_days = $6,
                max_upcoming_per_lot = $7 where id = $1`,
        [
          amenityId,
          input.description,
          input.opensAt,
          input.closesAt,
          input.maxHours,
          input.advanceDays,
          input.maxUpcomingPerLot,
        ],
      );
      await this.audit(tx, user, communityId, 'amenity.update', amenityId, { ...input });
      return amenityById(tx, amenityId);
    });
  }

  @Post('amenities/:amenityId/retire')
  @HttpCode(201)
  async retire(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('amenityId', ParseUUIDPipe) amenityId: string,
  ) {
    await this.access.assert(user, 'amenities.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireAmenity(tx, amenityId);
      await tx.query('update amenities set retired_at = now(), retired_by = $2 where id = $1 and retired_at is null', [
        amenityId,
        user.id,
      ]);
      await this.audit(tx, user, communityId, 'amenity.retire', amenityId, {});
      return amenityById(tx, amenityId);
    });
  }

  @Post('amenities/:amenityId/reactivate')
  @HttpCode(201)
  async reactivate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('amenityId', ParseUUIDPipe) amenityId: string,
  ) {
    await this.access.assert(user, 'amenities.manage', communityId);
    return this.unique(() =>
      this.db.withCommunity(communityId, async (tx) => {
        await requireAmenity(tx, amenityId);
        await tx.query('update amenities set retired_at = null, retired_by = null where id = $1', [amenityId]);
        await this.audit(tx, user, communityId, 'amenity.reactivate', amenityId, {});
        return amenityById(tx, amenityId);
      }),
    );
  }

  /** Lo ocupado de un día. El vecino ve de quién es solo lo de sus UF; la administración, todo. */
  @Get('amenities/:amenityId/day')
  async day(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('amenityId', ParseUUIDPipe) amenityId: string,
    @Query() query: unknown,
  ) {
    const granted = await this.access.assertAny(user, ['amenities.manage', 'amenities.book'], communityId);
    const { date } = parseBody(daySchema, query);
    const manager = granted.has('amenities.manage');
    return this.db.withCommunity(communityId, async (tx) => {
      const amenity = await requireAmenity(tx, amenityId);
      const { rows } = await tx.query<{
        id: string;
        from: string;
        until: string;
        mine: boolean;
        lotCode: string;
        bookedByName: string;
      }>(
        `select b.id, ${local('b.starts_at', 'HH24:MI')} as "from", ${local('b.ends_at', 'HH24:MI')} as until,
                b.lot_id in (${myLots('$3')}) as mine, l.code as "lotCode", b.booked_by_name as "bookedByName"
           from amenity_bookings b join lots l on l.id = b.lot_id
          where b.amenity_id = $1 and b.cancelled_at is null and ${local('b.starts_at', 'YYYY-MM-DD')} = $2
          order by b.starts_at`,
        [amenityId, date, user.id],
      );
      const bookings = rows.map((b) => ({
        id: b.id,
        from: b.from,
        until: b.until,
        mine: b.mine,
        lotCode: b.mine || manager ? b.lotCode : null,
        bookedByName: b.mine || manager ? b.bookedByName : null,
      }));
      return { amenity, date, bookings };
    });
  }

  @Post('amenities/:amenityId/bookings')
  @HttpCode(201)
  async book(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('amenityId', ParseUUIDPipe) amenityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'amenities.book', communityId);
    const input = parseBody(bookSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const amenity = await requireAmenity(tx, amenityId);
      if (amenity.retiredAt) throw new ConflictException('Ese espacio está dado de baja.');
      const link = await residentLink(tx, user.id, input.lotId);
      if (!link) throw new ForbiddenException('Solo reserva un residente vigente de esa UF.');
      if (input.from < amenity.opensAt || input.until > amenity.closesAt) {
        throw new ConflictException(`${amenity.name} se puede reservar de ${amenity.opensAt} a ${amenity.closesAt}.`);
      }
      if (minutes(input.until) - minutes(input.from) > amenity.maxHours * 60) {
        throw new ConflictException(`Se puede reservar hasta ${hoursText(amenity.maxHours)}.`);
      }
      const { rows: when } = await tx.query<{ startsAt: Date; endsAt: Date; past: boolean; tooFar: boolean }>(
        `select s as "startsAt", e as "endsAt", s <= now() as past,
                $1::date > (now() at time zone '${TIME_ZONE}')::date + $4::int as "tooFar"
           from (select ($1::date + $2::time) at time zone '${TIME_ZONE}' as s,
                        ($1::date + $3::time) at time zone '${TIME_ZONE}' as e) t`,
        [input.date, input.from, input.until, amenity.advanceDays],
      );
      if (when[0].past) throw new ConflictException('Ese horario ya pasó.');
      if (when[0].tooFar) {
        throw new ConflictException(`Se puede reservar hasta con ${amenity.advanceDays} días de anticipación.`);
      }
      // Dos pedidos por el mismo espacio se ordenan acá: el segundo ve la reserva del primero.
      await lock(tx, `amenity:${amenityId}`);
      const { rows: taken } = await tx.query(
        `select 1 from amenity_bookings
          where amenity_id = $1 and cancelled_at is null and starts_at < $3 and ends_at > $2 limit 1`,
        [amenityId, when[0].startsAt, when[0].endsAt],
      );
      if (taken[0]) throw new ConflictException('Ese horario ya está reservado.');
      const { rows: upcoming } = await tx.query<{ n: number }>(
        `select count(*)::int as n from amenity_bookings
          where amenity_id = $1 and lot_id = $2 and cancelled_at is null and ends_at > now()`,
        [amenityId, input.lotId],
      );
      if (upcoming[0].n >= amenity.maxUpcomingPerLot) {
        throw new ConflictException(
          `La UF ya tiene ${upcoming[0].n} ${upcoming[0].n === 1 ? 'reserva' : 'reservas'} por venir en ${amenity.name}.`,
        );
      }
      const { rows } = await tx
        .query<{ id: string }>(
          `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, note, booked_by,
                                         booked_by_person_id, booked_by_name)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
          [
            communityId,
            amenityId,
            input.lotId,
            when[0].startsAt,
            when[0].endsAt,
            input.note,
            user.id,
            link.personId,
            link.fullName,
          ],
        )
        .catch((err: unknown) => {
          // La base no deja grabar dos reservas vigentes que se pisan (restricción de exclusión).
          if (pgErrorCode(err) === PG_EXCLUSION_VIOLATION)
            throw new ConflictException('Ese horario ya está reservado.');
          throw err;
        });
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'booking.create',
        entity: 'amenity_booking',
        entityId: rows[0].id,
        detail: {
          bookingId: rows[0].id,
          amenityId,
          lotId: input.lotId,
          date: input.date,
          from: input.from,
          until: input.until,
        },
      });
      return bookingById(tx, rows[0].id);
    });
  }

  /** Las reservas de sus UF: las que vienen y las de los últimos 30 días, también las canceladas. */
  @Get('bookings/mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'amenities.book', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${BOOKING_SELECT}
          where b.lot_id in (${myLots('$1')}) and b.starts_at > now() - interval '30 days'
          order by b.starts_at desc limit 100`,
        [user.id],
      );
      return rows;
    });
  }

  /** Todas las reservas del barrio: las que vienen y las de los últimos 30 días. */
  @Get('bookings')
  async all(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'amenities.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `${BOOKING_SELECT} where b.starts_at > now() - interval '30 days' order by b.starts_at desc limit 300`,
      );
      return rows;
    });
  }

  /**
   * Cancelar: un residente vigente de la UF, mientras no empezó; la administración, siempre y con
   * motivo, que es lo que lee el vecino.
   */
  @Post('bookings/:bookingId/cancel')
  @HttpCode(201)
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: unknown,
  ) {
    const granted = await this.access.assertAny(user, ['amenities.manage', 'amenities.book'], communityId);
    const { reason } = parseBody(cancelSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows: found } = await tx.query<{ amenityId: string; lotId: string }>(
        'select amenity_id as "amenityId", lot_id as "lotId" from amenity_bookings where id = $1',
        [bookingId],
      );
      if (!found[0]) throw new NotFoundException('La reserva no existe en este barrio.');
      await lock(tx, `amenity:${found[0].amenityId}`);
      const { rows } = await tx.query<{ cancelled: boolean; started: boolean; eventTitle: string | null }>(
        `select cancelled_at is not null as cancelled, starts_at <= now() as started,
                (select e.title from events e where e.booking_id = b.id and e.cancelled_at is null) as "eventTitle"
           from amenity_bookings b where id = $1 for update`,
        [bookingId],
      );
      if (rows[0].cancelled) throw new ConflictException('Esa reserva ya estaba cancelada.');
      const link = granted.has('amenities.book') ? await residentLink(tx, user.id, found[0].lotId) : null;
      const manager = granted.has('amenities.manage');
      let byName: string;
      if (manager) {
        if (!reason) {
          throw new BadRequestException({
            message: 'Datos inválidos',
            errors: [{ field: 'reason', message: 'Escribí el motivo para avisarle al vecino.' }],
          });
        }
        byName = user.fullName;
      } else if (link) {
        if (rows[0].started) {
          throw new ConflictException('La reserva ya empezó: pedile a la administración que la cancele.');
        }
        if (rows[0].eventTitle) {
          throw new ConflictException(`Esa reserva tiene el evento «${rows[0].eventTitle}»: cancelá primero el evento.`);
        }
        byName = link.fullName;
      } else {
        throw new ForbiddenException('Solo la cancela un residente vigente de esa UF o la administración.');
      }
      await tx.query(
        `update amenity_bookings set cancelled_at = now(), cancelled_by = $2, cancelled_by_name = $3, cancel_reason = $4
          where id = $1`,
        [bookingId, user.id, byName, reason],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'booking.cancel',
        entity: 'amenity_booking',
        entityId: bookingId,
        detail: { bookingId, amenityId: found[0].amenityId, lotId: found[0].lotId, byAdministration: manager },
      });
      return bookingById(tx, bookingId);
    });
  }

  private async audit(tx: Tx, user: AuthUser, communityId: string, action: string, amenityId: string, detail: object) {
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action,
      entity: 'amenity',
      entityId: amenityId,
      detail: { amenityId, ...detail },
    });
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Ya hay un espacio con ese nombre.');
      throw err;
    }
  }
}

async function amenityById(tx: Tx, id: string): Promise<AmenityRow> {
  const { rows } = await tx.query<AmenityRow>(`${AMENITY_SELECT} where a.id = $1`, [id]);
  return rows[0];
}

async function requireAmenity(tx: Tx, id: string): Promise<AmenityRow> {
  const amenity = await amenityById(tx, id);
  if (!amenity) throw new NotFoundException('El espacio no existe en este barrio.');
  return amenity;
}

async function bookingById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${BOOKING_SELECT} where b.id = $1`, [id]);
  return rows[0];
}
