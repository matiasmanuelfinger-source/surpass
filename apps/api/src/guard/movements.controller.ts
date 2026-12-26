import { refuseIfUninsured } from '../insurance/insurance-rule';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { blankAsNull, documentNumber, optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { assistableRead, completeAssist } from '../devices/read-assist';
import {
  INSIDE_SELECT,
  MOVEMENT_SELECT,
  REJECTION_SELECT,
  RESIDENT_KINDS,
  TIME_ZONE,
  TODAY,
  isLatest,
  movementById,
  requireActiveLot,
  requireLot,
  VISITOR_CATEGORIES,
  requireOpenShift,
  vehicleField,
} from './guard-data';
import { ApprovedRequest, usableApproval } from '../consultations/consultation-data';
import { curfewAt, stayLimit } from '../platform/access-rules';
import { parsePhoto } from './photo';
import { usableEventGuest } from '../events/event-data';
import { usableWorker } from '../works/work-data';
import { refuseIfBlocked } from './block-list';
import {
  MovementRow,
  currentLinkKind,
  hasEffectiveExit,
  insertExit,
  latestOfChain,
  openStayOf,
  recordConsultation,
  usableAuthorization,
} from './movement-rules';
import { activeRejection, companionsField, identify, identityKey, lock, visitorSchema } from './visit-data';

/** Quién puede ver movimientos: la guardia los de su turno, la administración los de cualquier día. */
const VIEW: Action[] = ['movements.view_shift', 'movements.view_all'];

const reason = z.string().trim().min(5, 'Escribí el motivo').max(300);

const entrySchema = z
  .object({
    personId: z.string().uuid().optional(),
    visitor: visitorSchema.optional(),
    lotId: z.string().uuid(),
    plate: blankAsNull(plate),
    // A pie no lleva patente ni vehículo; en vehículo, la patente y cómo es.
    vehicle: vehicleField,
    companions: companionsField.default(0),
    notes: optionalText(300),
    method: z.enum(['manual', 'dni_scan', 'qr']).default('manual'),
    category: z.enum(VISITOR_CATEGORIES).default('visit'),
    // Invitación o autorización permanente con la que entra: no hace falta consultar a la UF.
    authorizationId: z.string().uuid().optional(),
    // Obrero de una obra de la UF: entra según la obra y su seguro, sin consultar.
    workerId: z.string().uuid().optional(),
    // Invitado de la lista de un evento de la UF: entra desde el rato antes que fija el barrio hasta que termina.
    eventGuestId: z.string().uuid().optional(),
    approval: z.object({ answeredByPersonId: z.string().uuid() }).optional(),
    // Consulta por el portal que un residente de la UF ya aprobó.
    consultationRequestId: z.string().uuid().optional(),
    override: z.object({ reason }).optional(),
    confirmAlreadyInside: z.boolean().default(false),
    photo: z.string().optional(),
    // Lectura de un equipo del puesto que la guardia completa («Asistir»).
    deviceReadId: z.string().uuid().optional(),
  })
  .refine((v) => (v.personId === undefined) !== (v.visitor === undefined), {
    path: ['visitor'],
    message: 'Indicá una persona del padrón o los datos de la visita',
  })
  .refine((v) => !v.vehicle || v.plate !== null, { path: ['plate'], message: 'Cargá la patente del vehículo' });

const exitSchema = z.union([
  z.object({ entryId: z.string().uuid(), deviceReadId: z.string().uuid().optional() }).strict(),
  z
    .object({
      personId: z.string().uuid(),
      lotId: z.string().uuid(),
      plate: blankAsNull(plate),
      deviceReadId: z.string().uuid().optional(),
    })
    .strict(),
]);

const rejectionSchema = z
  .object({
    personId: z.string().uuid().optional(),
    visitor: visitorSchema.optional(),
    lotId: z.string().uuid(),
    answeredByPersonId: z.string().uuid(),
  })
  .refine((v) => (v.personId === undefined) !== (v.visitor === undefined), {
    path: ['visitor'],
    message: 'Indicá una persona del padrón o los datos de la visita',
  });

const correctionSchema = z
  .object({
    reason,
    void: z.boolean().default(false),
    changes: z
      .object({
        fullName: z.string().trim().min(1).max(120),
        documentNumber: blankAsNull(documentNumber),
        plate: blankAsNull(plate),
        companions: companionsField,
        notes: optionalText(300),
      })
      .partial()
      .strict()
      .optional(),
  })
  .refine((v) => v.void !== (v.changes !== undefined && Object.keys(v.changes).length > 0), {
    path: ['changes'],
    message: 'Indicá qué dato corregir o anulá el movimiento, una de las dos cosas',
  });

/** Cuántos entran o salen juntos como mucho: un colectivo de una obra. */
const MAX_BATCH = 30;
const entryBatchSchema = z.object({
  entries: z
    .array(entrySchema)
    .min(1, 'Agregá al menos una persona')
    .max(MAX_BATCH, `Se pueden registrar hasta ${MAX_BATCH} juntos`),
});
const exitBatchSchema = z.object({
  exits: z
    .array(exitSchema)
    .min(1, 'Agregá al menos una persona')
    .max(MAX_BATCH, `Se pueden registrar hasta ${MAX_BATCH} juntos`),
});

/**
 * Corre el paso `index` de un ingreso o una salida de varios. Si falla, la respuesta lleva cuál
 * fue (`index`) con el mismo estado y mensaje que de a uno, así el puesto dice quién no pudo.
 */
async function inBatch<T>(index: number, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof HttpException) {
      const response = err.getResponse();
      const body = typeof response === 'string' ? { message: response } : response;
      throw new HttpException({ ...body, index }, err.getStatus());
    }
    throw err;
  }
}

/** Máximo de movimientos por consulta. El total real viaja aparte para que el panel avise si hay más. */
const MAX_LISTED = 500;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);




@Controller('communities/:communityId')
export class MovementsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  // ---- Ingresos ----

  @Post('movements/entries')
  async registerEntry(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(entrySchema, body);
    const photo = input.photo === undefined ? null : parsePhoto(input.photo);
    const mayOverride = input.override ? await this.access.has(user, 'rejection.override', communityId) : false;

    return this.db.withCommunity(communityId, async (tx) =>
      movementById(tx, await this.enter(tx, user, communityId, input, photo, mayOverride)),
    );
  }

  /**
   * Ingreso de varios juntos: un auto con varios, una cuadrilla. Cada uno se registra con las mismas
   * reglas que de a uno, y en una sola transacción: si uno no puede entrar, no entra ninguno y la
   * respuesta dice cuál (`index`, desde 0).
   */
  @Post('movements/entries/batch')
  async registerEntries(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { entries } = parseBody(entryBatchSchema, body);
    const mayOverride = entries.some((e) => e.override)
      ? await this.access.has(user, 'rejection.override', communityId)
      : false;
    return this.db.withCommunity(communityId, async (tx) => {
      const ids: string[] = [];
      // Con patente en el primero, el resto llegó en su vehículo: cada uno apunta a su ingreso.
      const driverPlate = entries[0].plate ?? null;
      for (const [index, input] of entries.entries()) {
        const photo = input.photo === undefined ? null : parsePhoto(input.photo);
        const ridesWith = index > 0 && driverPlate && !input.plate ? ids[0] : null;
        ids.push(await inBatch(index, () => this.enter(tx, user, communityId, input, photo, mayOverride, ridesWith)));
      }
      const movements = [];
      for (const id of ids) movements.push(await movementById(tx, id));
      return movements;
    });
  }

  /** Salida de varios juntos, en una sola transacción, como el ingreso. */
  @Post('movements/exits/batch')
  async registerExits(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { exits } = parseBody(exitBatchSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const ids: string[] = [];
      for (const [index, input] of exits.entries()) {
        ids.push(await inBatch(index, () => this.exit(tx, user, communityId, input)));
      }
      const movements = [];
      for (const id of ids) movements.push(await movementById(tx, id));
      return movements;
    });
  }

  /** Registra un ingreso dentro de la transacción y devuelve su id. */
  private async enter(
    tx: Tx,
    user: AuthUser,
    communityId: string,
    input: z.infer<typeof entrySchema>,
    photo: Buffer | null,
    mayOverride: boolean,
    ridesWith: string | null = null,
  ): Promise<string> {
    const shift = await requireOpenShift(tx, user.id);
    const assist = input.deviceReadId ? await assistableRead(tx, input.deviceReadId, shift, 'entry') : null;
    // Lo que leyó una cámara de patentes es la patente, si la guardia no cargó otra.
    const sentPlate = input.plate ?? (assist?.kind === 'plate_camera' ? assist.value : null);
    const lot = await requireActiveLot(tx, input.lotId);
    const who = await identify(tx, input);
    await lock(tx, identityKey(communityId, who));
    // Nada habilita el ingreso de alguien bloqueado: ni el padrón, ni una invitación, ni un supervisor.
    await refuseIfBlocked(this.db, tx, { communityId, userId: user.id, lotId: lot.id, who, plate: sentPlate });

    // Una autorización vigente o un vínculo vigente con la UF alcanzan para entrar. Sin
    // ninguno de los dos, decide la UF.
    const authorization = input.authorizationId
      ? await usableAuthorization(tx, communityId, input.authorizationId, lot.id)
      : null;
    const worker =
      !authorization && input.workerId ? await usableWorker(tx, input.workerId, lot.id, who.documentNumber) : null;
    const eventGuest =
      !authorization && !worker && input.eventGuestId
        ? await usableEventGuest(tx, input.eventGuestId, lot.id, who.documentNumber)
        : null;
    const linkKind =
      !authorization && !worker && !eventGuest && who.personId ? await currentLinkKind(tx, who.personId, lot.id) : null;
    let category: string;
    let basis: 'registry' | 'consultation' | 'override' | 'authorization' | 'work' | 'event';
    let consultationId: string | null = null;
    let approvedRequest: ApprovedRequest | null = null;
    const reviewFlags: string[] = [];
    if (authorization) {
      category = authorization.category;
      basis = 'authorization';
      // Lo que no coincide con lo declarado no frena el ingreso: queda marcado para el supervisor.
      if (authorization.guestDocument && who.documentNumber && authorization.guestDocument !== who.documentNumber) {
        reviewFlags.push('document_mismatch');
      }
      if (authorization.plate && sentPlate && authorization.plate !== sentPlate) {
        reviewFlags.push('plate_mismatch');
      }
    } else if (worker) {
      category = 'provider';
      basis = 'work';
    } else if (eventGuest) {
      category = 'visit';
      basis = 'event';
    } else if (linkKind) {
      category = RESIDENT_KINDS.includes(linkKind) ? 'resident' : linkKind;
      basis = 'registry';
      await refuseIfUninsured(tx, communityId, who.personId!, linkKind);
    } else {
      category = input.category;
      const rejectionId = await activeRejection(tx, lot.id, who);
      if (input.override) {
        if (!mayOverride) throw new ForbiddenException('Solo un supervisor puede pasar por alto un rechazo.');
        if (!rejectionId) {
          throw new BadRequestException('No hay un rechazo vigente para pasar por alto. Consultá a la UF.');
        }
        basis = 'override';
        consultationId = rejectionId;
      } else if (rejectionId) {
        throw new ConflictException({
          code: 'rejected',
          message: 'La UF rechazó esta visita. Solo un supervisor puede autorizar el ingreso, con motivo escrito.',
        });
      } else if (input.consultationRequestId) {
        // La UF ya respondió por el portal: vale lo que se consultó, no lo que diga este pedido.
        approvedRequest = await usableApproval(tx, input.consultationRequestId, lot.id, who);
        basis = 'consultation';
        consultationId = approvedRequest.consultationId;
        category = approvedRequest.category;
      } else if (input.approval) {
        basis = 'consultation';
        consultationId = await recordConsultation(tx, {
          communityId,
          lotId: lot.id,
          who,
          outcome: 'approved',
          answeredByPersonId: input.approval.answeredByPersonId,
          shiftId: shift.id,
          guardUserId: user.id,
        });
      } else {
        throw new ConflictException({
          code: 'needs_approval',
          message: 'No tiene autorización vigente para esa UF. Consultá a la UF antes de registrar el ingreso.',
        });
      }
    }

    if (category !== 'resident') {
      const open = await openStayOf(tx, who);
      if (open && !input.confirmAlreadyInside) {
        throw new ConflictException({
          code: 'already_inside',
          message: 'Esta persona figura adentro y no registró la salida.',
          inside: { entryId: open.id, since: open.occurred_at, lotCode: open.lot_code },
        });
      }
      if (open) await insertExit(tx, communityId, open, shift, user.id, 'regularization');
    }

    // Un delivery o servicio anunciado con su permanencia propia manda sobre la del barrio.
    const maxStay = authorization?.stayMinutes ?? (await stayLimit(tx, communityId, category));
    const curfew = await curfewAt(tx, communityId, category, who.personId, lot.id, {
      eventGuestId: eventGuest?.id ?? null,
      authorizationId: authorization?.id ?? null,
    });
    const { rows } = await tx.query<{ id: string }>(
      `with fresh as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                              category, person_id, full_name, document_number, lot_id, plate, companions, notes,
                              basis, consultation_id, override_reason, max_stay_minutes, authorization_id,
                              review_flags, work_worker_id, event_guest_id, vehicle, curfew_at, rides_with)
       select id, id, $1, 'entry', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22,
              $23, $24
         from fresh
       returning id`,
      [
        communityId,
        shift.id,
        shift.guardPostId,
        user.id,
        assist?.method ?? input.method,
        category,
        who.personId,
        who.fullName,
        who.documentNumber,
        lot.id,
        sentPlate,
        input.companions,
        input.notes,
        basis,
        consultationId,
        basis === 'override' ? input.override?.reason : null,
        maxStay,
        authorization?.id ?? null,
        reviewFlags,
        worker?.id ?? null,
        eventGuest?.id ?? null,
        input.vehicle ?? null,
        curfew,
        ridesWith,
      ],
    );
    const id = rows[0].id;
    if (photo) {
      await tx.query('insert into movement_photos (movement_id, community_id, content) values ($1, $2, $3)', [
        id,
        communityId,
        photo,
      ]);
    } else if (approvedRequest?.hasPhoto) {
      // La foto que vio el residente al aprobar queda como foto del ingreso.
      await tx.query(
        `insert into movement_photos (movement_id, community_id, content)
         select $1, community_id, photo from consultation_requests where id = $2`,
        [id, approvedRequest.id],
      );
    }
    if (assist) await completeAssist(tx, communityId, assist, id, user.id);
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'movement.entry',
      entity: 'movement',
      entityId: id,
      detail: {
        lotId: lot.id,
        ...(assist ? { deviceReadId: assist.id } : {}),
        category,
        basis,
        ...(authorization ? { authorizationId: authorization.id } : {}),
        ...(worker ? { workerId: worker.id } : {}),
        ...(eventGuest ? { eventGuestId: eventGuest.id } : {}),
        ...(approvedRequest ? { consultationRequestId: approvedRequest.id } : {}),
      },
    });
    return id;
  }

  // ---- Rechazos ----

  @Post('rejections')
  async registerRejection(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(rejectionSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const lot = await requireLot(tx, input.lotId);
      const who = await identify(tx, input);
      const id = await recordConsultation(tx, {
        communityId,
        lotId: lot.id,
        who,
        outcome: 'rejected',
        answeredByPersonId: input.answeredByPersonId,
        shiftId: shift.id,
        guardUserId: user.id,
      });
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'visit.reject',
        entity: 'consultation',
        entityId: id,
        detail: { lotId: lot.id, answeredByPersonId: input.answeredByPersonId },
      });
      const { rows } = await tx.query(`${REJECTION_SELECT} where q.id = $1`, [id]);
      return rows[0];
    });
  }

  // ---- Egresos ----

  @Post('movements/exits')
  async registerExit(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(exitSchema, body);
    return this.db.withCommunity(communityId, async (tx) =>
      movementById(tx, await this.exit(tx, user, communityId, input)),
    );
  }

  /** Registra una salida dentro de la transacción y devuelve su id. */
  private async exit(tx: Tx, user: AuthUser, communityId: string, input: z.infer<typeof exitSchema>): Promise<string> {
    const shift = await requireOpenShift(tx, user.id);
    const assist = input.deviceReadId ? await assistableRead(tx, input.deviceReadId, shift, 'exit') : null;
    const method = assist?.method ?? 'manual';
    let id: string;
    if ('entryId' in input) {
      const entry = await latestOfChain(tx, input.entryId);
      if (!entry || entry.direction !== 'entry') throw new NotFoundException('El ingreso no existe en este barrio');
      await lock(tx, `exit:${entry.origin_id}`);
      if (entry.voided) throw new ConflictException('Ese ingreso está anulado.');
      if (await hasEffectiveExit(tx, entry.origin_id)) {
        throw new ConflictException('Ese ingreso ya tiene registrada la salida.');
      }
      id = await insertExit(tx, communityId, entry, shift, user.id, method);
    } else {
      // Un residente sale sin que haga falta haber registrado su ingreso.
      const lot = await requireLot(tx, input.lotId);
      const who = await identify(tx, { personId: input.personId });
      const kind = await currentLinkKind(tx, input.personId, lot.id);
      if (!kind || !RESIDENT_KINDS.includes(kind)) {
        throw new BadRequestException('Solo un residente vigente de la UF puede salir sin un ingreso registrado.');
      }
      const { rows } = await tx.query<{ id: string }>(
        `with fresh as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                                category, person_id, full_name, document_number, lot_id, plate)
         select id, id, $1, 'exit', $2, $3, $4, $10, 'resident', $5, $6, $7, $8, $9 from fresh
         returning id`,
        [
          communityId,
          shift.id,
          shift.guardPostId,
          user.id,
          who.personId,
          who.fullName,
          who.documentNumber,
          lot.id,
          input.plate ?? (assist?.kind === 'plate_camera' ? assist.value : null),
          method,
        ],
      );
      id = rows[0].id;
    }
    if (assist) await completeAssist(tx, communityId, assist, id, user.id);
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'movement.exit',
      entity: 'movement',
      entityId: id,
      ...(assist ? { detail: { deviceReadId: assist.id } } : {}),
    });
    return id;
  }

  // ---- Consultas ----

  @Get('movements/inside')
  async inside(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, VIEW, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      // Primero quien pasó el toque de queda o su permanencia máxima.
      const { rows } = await tx.query(
        `${INSIDE_SELECT} order by (coalesce(now() >= m.curfew_at, false) or coalesce(now() > m.occurred_at + make_interval(mins => m.max_stay_minutes), false)) desc, m.occurred_at, m.id`,
      );
      return rows;
    });
  }

  /**
   * Con fecha: los movimientos de ese día (solo quien ve todo el barrio). Sin fecha: los de hoy
   * para quien ve todo el barrio, y los de su turno para la guardia. Lo más nuevo va primero.
   */
  @Get('movements')
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query('date') date?: string,
    @Query('limit') limitText?: string,
  ) {
    const granted = await this.access.assertAny(user, VIEW, communityId);
    const limit = limitText === undefined ? MAX_LISTED : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LISTED) {
      throw new BadRequestException(`El límite va de 1 a ${MAX_LISTED}`);
    }
    const seesAll = granted.has('movements.view_all');
    if (date !== undefined) {
      if (!dateSchema.safeParse(date).success) throw new BadRequestException('Fecha con formato AAAA-MM-DD');
      if (!seesAll) throw new ForbiddenException('Solo podés ver los movimientos de tu turno.');
    }
    return this.db.withCommunity(communityId, async (tx) => {
      let range: { movements: string; rejections: string; params: unknown[] };
      if (seesAll) {
        const day = date === undefined ? TODAY : '$1::date';
        const from = `(${day}::timestamp at time zone '${TIME_ZONE}')`;
        const to = `((${day} + 1)::timestamp at time zone '${TIME_ZONE}')`;
        range = {
          movements: `m.occurred_at >= ${from} and m.occurred_at < ${to}`,
          rejections: `q.created_at >= ${from} and q.created_at < ${to}`,
          params: date === undefined ? [] : [date],
        };
      } else {
        const shift = await requireOpenShift(tx, user.id);
        range = { movements: 'm.occurred_at >= $1', rejections: 'q.created_at >= $1', params: [shift.startedAt] };
      }
      const movements = await tx.query(
        `${MOVEMENT_SELECT} where ${range.movements} and ${isLatest('m')}
          order by m.occurred_at desc, m.created_at desc limit ${limit}`,
        range.params,
      );
      const total = await tx.query<{ n: number }>(
        `select count(*)::int as n from movements m where ${range.movements} and ${isLatest('m')}`,
        range.params,
      );
      const rejections = await tx.query(
        `${REJECTION_SELECT} where q.outcome = 'rejected' and ${range.rejections} order by q.created_at desc limit 200`,
        range.params,
      );
      return { movements: movements.rows, rejections: rejections.rows, total: total.rows[0].n };
    });
  }

  @Get('movements/:movementId/photo')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('movementId', ParseUUIDPipe) movementId: string,
  ): Promise<StreamableFile> {
    await this.access.assertAny(user, VIEW, communityId);
    const content = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer }>(
        `select ph.content from movements m
           join movement_photos ph on ph.movement_id = coalesce(m.entry_origin_id, m.origin_id)
          where m.id = $1`,
        [movementId],
      );
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException('Ese movimiento no tiene foto');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  // ---- Correcciones ----

  /** Un movimiento no se toca: la corrección es un registro nuevo que apunta al que reemplaza. */
  @Post('movements/:movementId/corrections')
  async correct(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('movementId', ParseUUIDPipe) movementId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.correct', communityId);
    const input = parseBody(correctionSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<MovementRow & { superseded: boolean }>(
        `select m.*, not ${isLatest('m')} as superseded from movements m where m.id = $1`,
        [movementId],
      );
      const current = found.rows[0];
      if (!current) throw new NotFoundException('El movimiento no existe en este barrio');
      await lock(tx, `exit:${current.direction === 'entry' ? current.origin_id : (current.entry_origin_id ?? current.origin_id)}`);
      if (current.superseded) {
        throw new ConflictException('Ese movimiento ya fue corregido. Corregí la versión vigente.');
      }
      if (current.voided) throw new ConflictException('Ese movimiento está anulado.');
      if (input.void && current.direction === 'entry' && (await hasEffectiveExit(tx, current.origin_id))) {
        throw new ConflictException('Ese ingreso ya tiene salida. Anulá primero la salida.');
      }

      const changes = input.changes ?? {};
      const next = {
        full_name: changes.fullName ?? current.full_name,
        document_number: 'documentNumber' in changes ? changes.documentNumber : current.document_number,
        plate: 'plate' in changes ? changes.plate : current.plate,
        companions: changes.companions ?? current.companions,
        notes: 'notes' in changes ? changes.notes : current.notes,
      };
      const same = (Object.keys(next) as (keyof typeof next)[]).every((key) => next[key] === current[key]);
      if (!input.void && same) throw new BadRequestException('La corrección no cambia ningún dato.');

      let inserted;
      try {
        inserted = await tx.query<{ id: string }>(
          `insert into movements (origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                  method, category, person_id, full_name, document_number, lot_id, plate, companions,
                                  notes, basis, consultation_id, override_reason, max_stay_minutes, entry_origin_id,
                                  authorization_id, review_flags, work_worker_id, event_guest_id,
                                  corrects_movement_id, correction_reason, corrected_by_user_id, voided, vehicle, curfew_at)
           select origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                  method, category, person_id, $2, $3, lot_id, $4, $5,
                  $6, basis, consultation_id, override_reason, max_stay_minutes, entry_origin_id,
                  authorization_id, review_flags, work_worker_id, event_guest_id,
                  id, $7, $8, $9, case when $4::text is null then null else vehicle end, curfew_at
             from movements where id = $1
           returning id`,
          [
            current.id,
            next.full_name,
            next.document_number,
            next.plate,
            next.companions,
            next.notes,
            input.reason,
            user.id,
            input.void,
          ],
        );
      } catch (err) {
        // Dos supervisores corrigiendo lo mismo a la vez: gana el primero.
        if ((err as { constraint?: string }).constraint === 'movements_one_correction') {
          throw new ConflictException('Ese movimiento ya fue corregido. Corregí la versión vigente.');
        }
        throw err;
      }
      const id = inserted.rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'movement.correct',
        entity: 'movement',
        entityId: id,
        detail: { correctsMovementId: current.id, voided: input.void },
      });
      return movementById(tx, id);
    });
  }

  // ---- Ayudas ----

  /** Datos de quien entra o es rechazado: del padrón si se indicó una persona, o los que cargó el guardia. */
  /**
   * Autorización con la que se quiere entrar, si sirve ahora. La fila queda tomada hasta el final
   * de la operación: dos puestos que leen el mismo QR a la vez no gastan dos veces un solo uso.
   */
}
