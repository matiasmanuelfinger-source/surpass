import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { residentLink } from '../authorizations/authorization-data';
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { REQUEST_SELECT, RequestRow, lockRequest, requestState, toResidentView } from './consultation-data';

const answerSchema = z.object({ outcome: z.enum(['approved', 'rejected']) }).strict();

/**
 * Consulta de la guardia, del lado del residente: ver quién espera en la entrada y aprobar o
 * rechazar. Responde cualquier residente vigente del lote y vale la primera respuesta.
 */
@Controller('communities/:communityId/portal/consultation-requests')
export class PortalConsultationsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** Consultas que esperan una respuesta de este residente. */
  @Get()
  async pending(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'guard_queries.respond', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<RequestRow>(
        `${REQUEST_SELECT}
          where q.id is null and r.cancelled_at is null and r.expires_at > now()
            and r.lot_id in (select k.lot_id from persons p join lot_links k on k.person_id = p.id
                              where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
          order by r.created_at, r.id`,
        [user.id, RESIDENT_KINDS],
      );
      return rows.map(toResidentView);
    });
  }

  @Post(':requestId/answer')
  async answer(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'guard_queries.respond', communityId);
    const input = parseBody(answerSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const row = await lockRequest(tx, requestId);
      if (!row) throw new NotFoundException('La consulta no existe.');
      const link = await residentLink(tx, user.id, row.lotId);
      if (!link) throw new ForbiddenException('Solo responde un residente vigente de ese lote.');
      if (row.outcome) throw new ConflictException(`Ya respondió ${row.answeredBy}.`);
      const state = requestState(row);
      if (state === 'cancelled') throw new ConflictException('La guardia retiró esta consulta.');
      if (state !== 'waiting') throw new ConflictException('Esta consulta ya venció.');

      // La respuesta queda asentada igual que la de una llamada, a nombre del turno que consultó.
      await tx.query(
        `insert into consultations (community_id, lot_id, person_id, visitor_name, visitor_document, channel, outcome,
                                    answered_by_person_id, answered_by_name, shift_id, guard_user_id, request_id)
         select r.community_id, r.lot_id, r.person_id, r.visitor_name, r.visitor_document, 'portal', $2, $3, $4,
                r.shift_id, r.guard_user_id, r.id
           from consultation_requests r where r.id = $1`,
        [requestId, input.outcome, link.personId, link.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'consultation_request.answer',
        entity: 'consultation_request',
        entityId: requestId,
        detail: { lotId: row.lotId, outcome: input.outcome },
      });
      return { id: requestId, outcome: input.outcome };
    });
  }

  /** Foto de quien espera, tomada en el puesto. La ve solo un residente del lote consultado. */
  @Get(':requestId/photo')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'guard_queries.respond', communityId);
    const content = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ lot_id: string; photo: Buffer | null }>(
        'select lot_id, photo from consultation_requests where id = $1',
        [requestId],
      );
      if (!rows[0]) throw new NotFoundException('La consulta no existe.');
      if (!(await residentLink(tx, user.id, rows[0].lot_id))) {
        throw new ForbiddenException('Solo la ve un residente vigente de ese lote.');
      }
      return rows[0].photo;
    });
    if (!content) throw new NotFoundException('Esa consulta no tiene foto');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }
}
