import { PushService } from '../push/push.service';
import { residentUsers, shortWhen } from '../push/recipients';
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
import { TIME_ZONE } from '../guard/guard-data';
import { lock } from '../guard/visit-data';
import { chargeBooking, refundBooking } from '../fees/ledger';
import { isoDate } from '../registry/registry.controller';
import {
  AMENITY_SELECT,
  AmenityRow,
  BOOKING_SELECT,
  amenityById,
  bookingById,
  lateCancel,
  local,
  myLots,
  insertBooking,
  offerFreedSlot,
  requireAmenity,
  slotTaken,
  slotTimes,
} from './booking-rules';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');
const halfHour = time.refine((v) => v.endsWith(':00') || v.endsWith(':30'), 'Elegí horarios en punto o y media.');

const settings = {
  description: optionalText(300),
  opensAt: time,
  closesAt: time,
  maxHours: z.number().int().min(1).max(24).default(4),
  advanceDays: z.number().int().min(1).max(90).default(30),
  maxUpcomingPerLot: z.number().int().min(1).max(10).default(2),
  // Cada reserva espera que la administración la apruebe.
  requiresApproval: z.boolean().default(false),
  // Precio por reserva: pasa a la cuenta de expensas de la UF cuando la reserva queda confirmada.
  price: z
    .number({ message: 'Escribí el precio como un número.' })
    .positive('El precio tiene que ser mayor que cero.')
    .max(10_000_000, 'Ese precio es demasiado alto.')
    .refine((v) => Math.round(v * 100) === v * 100, 'El precio va con hasta dos decimales.')
    .nullable()
    .default(null),
  // Hasta cuántas horas antes el vecino cancela sin cargo; después, el cargo queda. Solo con precio.
  freeCancelHours: z
    .number({ message: 'Escribí las horas como un número.' })
    .int('Escribí horas enteras.')
    .min(1, 'Tiene que ser al menos 1 hora.')
    .max(168, 'Puede ser hasta 168 horas (una semana).')
    .nullable()
    .default(null),
  // Qué parte del precio paga quien cancela pasado el plazo. Sin elegir, el precio entero.
  lateCancelPercent: z
    .number({ message: 'Escribí el porcentaje como un número.' })
    .int('Escribí un porcentaje entero.')
    .min(1, 'El porcentaje tiene que ser al menos 1.')
    .max(100, 'El porcentaje puede ser hasta 100.')
    .nullable()
    .default(null),
};
const percentNeedsTerm = {
  check: (v: { freeCancelHours: number | null; lateCancelPercent: number | null }) =>
    v.lateCancelPercent === null || v.freeCancelHours !== null,
  params: {
    message: 'El porcentaje por cancelar tarde va con un plazo para cancelar sin cargo.',
    path: ['lateCancelPercent'],
  },
};
const cancelNeedsPrice = {
  check: (v: { price: number | null; freeCancelHours: number | null }) => v.freeCancelHours === null || v.price !== null,
  params: { message: 'El plazo para cancelar sin cargo va con un precio.', path: ['freeCancelHours'] },
};
const opensBeforeClosing = {
  check: (v: { opensAt: string; closesAt: string }) => v.closesAt > v.opensAt,
  params: { message: 'El cierre tiene que ser después de la apertura.', path: ['closesAt'] },
};

const createSchema = z
  .object({ name: z.string().trim().min(1, 'Escribí el nombre del espacio.').max(80), ...settings })
  .strict()
  .refine(opensBeforeClosing.check, opensBeforeClosing.params)
  .refine(cancelNeedsPrice.check, cancelNeedsPrice.params)
  .refine(percentNeedsTerm.check, percentNeedsTerm.params);
const updateSchema = z
  .object(settings)
  .strict()
  .refine(opensBeforeClosing.check, opensBeforeClosing.params)
  .refine(cancelNeedsPrice.check, cancelNeedsPrice.params)
  .refine(percentNeedsTerm.check, percentNeedsTerm.params);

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
const rejectSchema = z
  .object({ reason: z.string().trim().min(1, 'Escribí el motivo para avisarle al vecino.').max(300) })
  .strict();
const daySchema = z.object({ date: isoDate }).strict();


/**
 * Reservas de espacios comunes. La administración arma los espacios (horario, largo máximo,
 * anticipación y tope de reservas por UF); un residente vigente reserva para su UF.
 */
@Controller('communities/:communityId')
export class AmenitiesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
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
                                  max_upcoming_per_lot, created_by, requires_approval, price, free_cancel_hours,
                                  late_cancel_percent)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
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
            input.requiresApproval,
            input.price,
            input.freeCancelHours,
            input.lateCancelPercent,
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
                max_upcoming_per_lot = $7, requires_approval = $8, price = $9,
                free_cancel_hours = $10, late_cancel_percent = $11 where id = $1`,
        [
          amenityId,
          input.description,
          input.opensAt,
          input.closesAt,
          input.maxHours,
          input.advanceDays,
          input.maxUpcomingPerLot,
          input.requiresApproval,
          input.price,
          input.freeCancelHours,
          input.lateCancelPercent,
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
      const link = await residentLink(tx, user.id, input.lotId);
      if (!link) throw new ForbiddenException('Solo reserva un residente vigente de esa UF.');
      const times = await slotTimes(tx, amenity, input);
      // Dos pedidos por el mismo espacio se ordenan acá: el segundo ve la reserva del primero.
      await lock(tx, `amenity:${amenityId}`);
      if (await slotTaken(tx, amenityId, times.startsAt, times.endsAt)) {
        throw new ConflictException('Ese horario ya está reservado.');
      }
      const bookingId = await insertBooking(tx, communityId, amenity, input.lotId, times, input.note, user.id, link);
      const rows = [{ id: bookingId }];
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
      const { rows } = await tx.query<{ cancelled: boolean; started: boolean; late: boolean; percent: number | null; eventTitle: string | null }>(
        `select cancelled_at is not null as cancelled, starts_at <= now() as started, ${lateCancel('b')} as late,
                late_cancel_percent as percent,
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
      // El vecino que cancela pasado el plazo sin cargo paga igual; la administración siempre lo anula.
      // Con porcentaje, queda esa parte del cargo y el resto se devuelve.
      const keptCharge = !manager && rows[0].late;
      const keptPercent = keptCharge ? (rows[0].percent ?? 100) : 0;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'booking.cancel',
        entity: 'amenity_booking',
        entityId: bookingId,
        detail: {
          bookingId,
          amenityId: found[0].amenityId,
          lotId: found[0].lotId,
          byAdministration: manager,
          keptCharge,
          ...(keptCharge && keptPercent < 100 ? { keptPercent } : {}),
        },
      });
      if (keptCharge && keptPercent < 100) {
        await refundBooking(tx, user.id, communityId, bookingId, `Canceló tarde: se cobra el ${keptPercent} % de la reserva.`, keptPercent);
      } else if (!keptCharge) await refundBooking(
        tx,
        user.id,
        communityId,
        bookingId,
        manager ? `Se canceló la reserva: ${reason}` : 'Se canceló la reserva.',
      );
      if (manager) {
        await this.tellBooker(tx, communityId, bookingId, 'Cancelaron tu reserva', `Motivo: ${reason}`);
      }
      await this.offerAndTell(tx, communityId, found[0].amenityId, user.id);
      return bookingById(tx, bookingId);
    });
  }

  /** La administración aprueba una reserva que lo espera. Se revisa una sola vez. */
  @Post('bookings/:bookingId/approve')
  @HttpCode(201)
  async approve(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ) {
    await this.access.assert(user, 'amenities.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const booking = await this.reviewable(tx, bookingId);
      await tx.query(
        `insert into amenity_booking_reviews (community_id, booking_id, decision, reviewed_by, reviewed_by_name)
         values ($1, $2, 'approved', $3, $4)`,
        [communityId, bookingId, user.id, user.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'booking.approve',
        entity: 'amenity_booking',
        entityId: bookingId,
        detail: { bookingId, amenityId: booking.amenityId, lotId: booking.lotId },
      });
      await chargeBooking(tx, user.id, communityId, bookingId);
      await this.tellBooker(tx, communityId, bookingId, 'Aprobaron tu reserva', 'Ya está confirmada.');
      return bookingById(tx, bookingId);
    });
  }

  /** La rechaza con motivo: queda cancelada, el horario se libera y pasa a la lista de espera. */
  @Post('bookings/:bookingId/reject')
  @HttpCode(201)
  async reject(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'amenities.manage', communityId);
    const { reason } = parseBody(rejectSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const booking = await this.reviewable(tx, bookingId);
      await tx.query(
        `insert into amenity_booking_reviews (community_id, booking_id, decision, reason, reviewed_by, reviewed_by_name)
         values ($1, $2, 'rejected', $3, $4, $5)`,
        [communityId, bookingId, reason, user.id, user.fullName],
      );
      await tx.query(
        `update amenity_bookings set cancelled_at = now(), cancelled_by = $2, cancelled_by_name = $3, cancel_reason = $4
          where id = $1`,
        [bookingId, user.id, user.fullName, reason],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'booking.reject',
        entity: 'amenity_booking',
        entityId: bookingId,
        detail: { bookingId, amenityId: booking.amenityId, lotId: booking.lotId, reason },
      });
      await this.tellBooker(tx, communityId, bookingId, 'Rechazaron tu reserva', `Motivo: ${reason}`);
      await this.offerAndTell(tx, communityId, booking.amenityId, user.id);
      return bookingById(tx, bookingId);
    });
  }

  /** La reserva, con el candado de su espacio, si todavía espera la aprobación. */
  /** Le avisa a quien reservó, si sigue siendo residente de la UF. */
  private async tellBooker(tx: Tx, communityId: string, bookingId: string, title: string, detail: string) {
    const { rows } = await tx.query<{ bookedBy: string; lotId: string; startsAt: Date; amenity: string }>(
      `select b.booked_by as "bookedBy", b.lot_id as "lotId", b.starts_at as "startsAt", a.name as amenity
         from amenity_bookings b join amenities a on a.id = b.amenity_id where b.id = $1`,
      [bookingId],
    );
    const b = rows[0];
    const residents = await residentUsers(tx, communityId, [b.lotId]);
    this.push.notifyAfter(tx, residents.includes(b.bookedBy) ? [b.bookedBy] : [], {
      title,
      body: `${b.amenity}, ${await shortWhen(tx, b.startsAt)}. ${detail}`,
      url: `/b/${communityId}/reservas`,
      tag: `reserva-${bookingId}`,
      topic: 'bookings',
    });
  }

  /** Pasa el horario liberado a la lista de espera y avisa a quien le tocó. */
  private async offerAndTell(tx: Tx, communityId: string, amenityId: string, actorUserId: string) {
    for (const given of await offerFreedSlot(tx, communityId, amenityId, actorUserId)) {
      await this.tellBooker(tx, communityId, given, 'Se liberó el horario que esperabas', 'Ya es tu reserva (de la lista de espera).');
    }
  }

  private async reviewable(tx: Tx, bookingId: string) {
    const { rows: found } = await tx.query<{ amenityId: string }>(
      'select amenity_id as "amenityId" from amenity_bookings where id = $1',
      [bookingId],
    );
    if (!found[0]) throw new NotFoundException('La reserva no existe en este barrio.');
    await lock(tx, `amenity:${found[0].amenityId}`);
    const { rows } = await tx.query<{
      amenityId: string;
      lotId: string;
      needsApproval: boolean;
      cancelled: boolean;
      reviewed: boolean;
      ended: boolean;
    }>(
      `select amenity_id as "amenityId", lot_id as "lotId", needs_approval as "needsApproval",
              cancelled_at is not null as cancelled, ends_at <= now() as ended,
              exists (select 1 from amenity_booking_reviews r where r.booking_id = b.id) as reviewed
         from amenity_bookings b where id = $1 for update`,
      [bookingId],
    );
    const booking = rows[0];
    if (!booking.needsApproval) throw new ConflictException('Esa reserva no pide aprobación.');
    if (booking.reviewed) throw new ConflictException('Esa reserva ya se revisó.');
    if (booking.cancelled) throw new ConflictException('Esa reserva está cancelada.');
    if (booking.ended) throw new ConflictException('Esa reserva ya pasó.');
    return booking;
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
