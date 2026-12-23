import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { blankAsNull, optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { VISITOR_CATEGORIES, requireActiveLot, requireOpenShift } from '../guard/guard-data';
import { parsePhoto } from '../guard/photo';
import { PushService, VISIT_LABEL } from '../push/push.service';
import { refuseIfBlocked } from '../guard/block-list';
import { activeRejection, companionsField, identify, identityKey, lock, visitorSchema } from '../guard/visit-data';
import {
  REJECTION_SHOWN_MINUTES,
  LONGEST_OPEN_MINUTES,
  consultationLifetimeMinutes,
  REQUEST_SELECT,
  RequestRow,
  consultationTimeout,
  lockRequest,
  portalRecipients,
  portalRecipientUsers,
  requestById,
  requestState,
  toGuardView,
  waitingRequest,
} from './consultation-data';

const requestSchema = z
  .object({
    personId: z.string().uuid().optional(),
    visitor: visitorSchema.optional(),
    lotId: z.string().uuid(),
    category: z.enum(VISITOR_CATEGORIES).default('visit'),
    plate: blankAsNull(plate),
    companions: companionsField.default(0),
    notes: optionalText(300),
    photo: z.string().optional(),
  })
  .strict()
  .refine((v) => (v.personId === undefined) !== (v.visitor === undefined), {
    path: ['visitor'],
    message: 'Indicá una persona del padrón o los datos de la visita',
  });

/**
 * Consulta a la UF por el portal, del lado de la guardia: enviar el pedido, mirar si ya
 * respondieron y retirarlo. La respuesta la da un residente en `PortalConsultationsController`.
 */
@Controller('communities/:communityId/consultation-requests')
export class ConsultationRequestsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(requestSchema, body);
    const photo = input.photo === undefined ? null : parsePhoto(input.photo);

    const created = await this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const lot = await requireActiveLot(tx, input.lotId);
      const who = await identify(tx, input);
      await lock(tx, identityKey(communityId, who));
      await refuseIfBlocked(this.db, tx, { communityId, userId: user.id, lotId: lot.id, who, plate: input.plate });

      if (await activeRejection(tx, lot.id, who)) {
        throw new ConflictException({
          code: 'rejected',
          message: 'La UF rechazó esta visita. Solo un supervisor puede autorizar el ingreso, con motivo escrito.',
        });
      }
      const waiting = await waitingRequest(tx, lot.id, who);
      if (waiting) {
        throw new ConflictException({
          code: 'already_waiting',
          requestId: waiting,
          message: 'Ya hay una consulta esperando respuesta por esta visita.',
        });
      }
      const recipients = await portalRecipients(tx, communityId, lot.id);
      if (recipients.length === 0) {
        throw new ConflictException({
          code: 'no_portal',
          message: 'Ningún residente de esa UF usa el portal. Llamá por teléfono.',
        });
      }

      const timeout = await consultationTimeout(tx, communityId);
      const lifetime = await consultationLifetimeMinutes(tx, communityId);
      const { rows } = await tx.query<{ id: string }>(
        `insert into consultation_requests (community_id, lot_id, person_id, visitor_name, visitor_document, category, plate,
                                            companions, notes, photo, shift_id, guard_post_id, guard_user_id,
                                            call_after, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                 now() + make_interval(secs => $14), now() + make_interval(secs => greatest($14, $15)))
         returning id`,
        [
          communityId,
          lot.id,
          who.personId,
          who.fullName,
          who.documentNumber,
          input.category,
          input.plate,
          input.companions,
          input.notes,
          photo,
          shift.id,
          shift.guardPostId,
          user.id,
          timeout,
          lifetime * 60,
        ],
      );
      const id = rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'consultation_request.create',
        entity: 'consultation_request',
        entityId: id,
        detail: { lotId: lot.id, category: input.category },
      });
      const view = toGuardView((await requestById(tx, id)) as RequestRow, recipients);
      return { view, id, lotCode: lot.code, visitor: who.fullName, pushTo: await portalRecipientUsers(tx, communityId, lot.id) };
    });
    // Con el teléfono bloqueado: a cada residente de la UF que activó los avisos.
    this.push.notify(created.pushTo, {
      title: 'Consulta de la guardia',
      body: `${created.visitor} quiere entrar a la UF ${created.lotCode} (${VISIT_LABEL[input.category] ?? input.category}). Tocá para responder.`,
      url: `/b/${communityId}/inicio`,
      tag: `consulta-${created.id}`,
    });
    return created.view;
  }

  /**
   * Consultas en curso del barrio: las que esperan respuesta, las aprobadas que todavía no se
   * usaron y los rechazos de los últimos minutos, para el guardia que mientras tanto atendió a otro.
   * Un rechazo que un supervisor ya pasó por alto no figura: esa visita entró.
   */
  @Get()
  async open(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<RequestRow>(
        `${REQUEST_SELECT}
          where r.cancelled_at is null and r.created_at > now() - make_interval(mins => $1)
          order by r.created_at, r.id`,
        [LONGEST_OPEN_MINUTES],
      );
      return rows
        .filter((row) => {
          const state = requestState(row);
          if (state === 'rejected') return !row.overridden && (row.answeredAgo as number) <= REJECTION_SHOWN_MINUTES * 60;
          return state === 'waiting' || state === 'approved';
        })
        .map((row) => toGuardView(row, []));
    });
  }

  @Get(':requestId')
  async status(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const row = await requestById(tx, requestId);
      if (!row) throw new NotFoundException('La consulta no existe en este barrio');
      return toGuardView(row, await portalRecipients(tx, communityId, row.lotId));
    });
  }

  /** La guardia retira la consulta: la visita se fue o se resolvió por teléfono. */
  @Post(':requestId/cancel')
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const row = await lockRequest(tx, requestId);
      if (!row) throw new NotFoundException('La consulta no existe en este barrio');
      if (row.outcome) {
        throw new ConflictException({
          code: 'already_answered',
          state: requestState(row),
          message: `Ya respondió ${row.answeredBy}.`,
        });
      }
      if (row.cancelled) throw new ConflictException('Esa consulta ya estaba retirada.');
      await tx.query('update consultation_requests set cancelled_at = now() where id = $1', [requestId]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'consultation_request.cancel',
        entity: 'consultation_request',
        entityId: requestId,
      });
      return toGuardView((await requestById(tx, requestId)) as RequestRow, []);
    });
  }
}
