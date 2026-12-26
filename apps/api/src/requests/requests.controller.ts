import { PushService } from '../push/push.service';
import { residentUsers } from '../push/recipients';
import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  BadRequestException,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { residentLink } from '../authorizations/authorization-data';
import { AccessService } from '../authz/access.service';
import { rolesWith } from '../authz/community-roles';
import { checkPosition, insertPhotos, parsePhotos, photoAt, photoCount, photosField } from '../common/attached-photos';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { lock } from '../guard/visit-data';

import { REQUEST_CATEGORIES, REQUEST_STATUSES } from './request-categories';
import {
  ANSWERED_AT_SQL,
  DUE_AT_SQL,
  MAX_DEADLINE_HOURS,
  ResponseDeadlines,
  responseDeadlinesOf,
  withResponseDeadlines,
} from './response-deadlines';
export { REQUEST_CATEGORIES, REQUEST_STATUSES };
/** Cómo se dice cada estado en el aviso al vecino. */
const REQUEST_STATUS_TEXT: Record<string, string> = {
  open: 'reabierto',
  in_progress: 'en curso',
  resolved: 'resuelto',
  rejected: 'rechazado',
};
/** Un pedido cerrado ya no admite mensajes: si el problema sigue, se abre uno nuevo. */
const CLOSED = ['resolved', 'rejected'];

/** Texto que tiene que venir escrito, con el mensaje que ve la persona si falta. */
const required = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max)
    .default('')
    .refine((v) => v !== '', message);

const createSchema = z
  .object({
    lotId: z.string().uuid(),
    category: z.enum(REQUEST_CATEGORIES),
    title: required(120, 'Escribí de qué se trata.'),
    description: required(2000, 'Contá qué pasa.'),
    photos: photosField('pedido'),
  })
  .strict();

const updateSchema = z
  .object({
    message: required(2000, 'Escribí la respuesta.'),
    status: z.enum(REQUEST_STATUSES).optional(),
    photos: photosField('mensaje'),
  })
  .strict();

const assignSchema = z.object({ userId: z.string().uuid().nullable() }).strict();

const hours = z
  .number()
  .int('El plazo va en horas enteras.')
  .min(1, 'El plazo es de al menos 1 hora.')
  .max(MAX_DEADLINE_HOURS, 'El plazo es de hasta 30 días (720 horas).')
  .nullable();
const deadlinesSchema = z
  .object({ hours: z.object(Object.fromEntries(REQUEST_CATEGORIES.map((c) => [c, hours.optional()]))).strict() })
  .strict();

/** Los roles del barrio que atienden pedidos: a ellos se les puede asignar uno. */

const listSchema = z.object({ status: z.enum(['pending', 'all']).default('pending') }).strict();

const STATUS_OF = (alias: string) => `coalesce(
  (select u.status_to from request_updates u
    where u.request_id = ${alias}.id and u.status_to is not null
    order by u.created_at desc, u.id desc limit 1),
  'open')`;

const REQUEST_SELECT = `
  select r.id, r.lot_id as "lotId", l.code as "lotCode", r.category, r.title, r.description,
         r.created_by_name as "createdByName", r.created_at as "createdAt",
         ${STATUS_OF('r')} as status, ${photoCount('request', 'r')} as photos,
         (select count(*)::int from request_updates u where u.request_id = r.id) as "updatesCount",
         coalesce((select max(u.created_at) from request_updates u where u.request_id = r.id), r.created_at)
           as "lastActivityAt",
         (select case when a.assignee_id is null then null
                      else json_build_object('userId', a.assignee_id, 'fullName', a.assignee_name) end
            from request_assignments a where a.request_id = r.id
           order by a.created_at desc, a.id desc limit 1) as "assignedTo",
         ${DUE_AT_SQL} as "dueAt", ${ANSWERED_AT_SQL} as "answeredAt",
         coalesce(${STATUS_OF('r')} in ('open', 'in_progress') and ${ANSWERED_AT_SQL} is null
                  and now() > ${DUE_AT_SQL}, false) as overdue
    from requests r join lots l on l.id = r.lot_id`;

/** El vecino no ve el plazo de respuesta: es para ordenar el trabajo de quien atiende. */
function forResident<T extends { dueAt: unknown; answeredAt: unknown; overdue: unknown }>(view: T) {
  const { dueAt: _d, answeredAt: _a, overdue: _o, ...rest } = view;
  return rest;
}

interface RequestView {
  id: string;
  lotId: string;
  lotCode: string;
  category: string;
  title: string;
  description: string;
  createdByName: string;
  createdAt: string;
  status: string;
  photos: number;
  updatesCount: number;
  lastActivityAt: string;
  assignedTo: { userId: string; fullName: string } | null;
  dueAt: string | null;
  answeredAt: string | null;
  overdue: boolean;
}

/**
 * Pedidos y reclamos: el vecino escribe por su UF y la administración, su personal o la
 * intendencia contestan hasta resolverlo o rechazarlo. Todo queda como conversación.
 */
@Controller('communities/:communityId/requests')
export class RequestsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post()
  @HttpCode(201)
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'requests.create', communityId);
    const input = parseBody(createSchema, body);
    const photos = parsePhotos(input.photos);
    return this.db.withCommunity(communityId, async (tx) => {
      const link = await residentLink(tx, user.id, input.lotId);
      if (!link) throw new ForbiddenException('Solo escribe un residente vigente de esa UF.');
      const { rows } = await tx.query<{ id: string }>(
        `insert into requests (community_id, lot_id, category, title, description, created_by, person_id, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
        [
          communityId,
          input.lotId,
          input.category,
          input.title,
          input.description,
          user.id,
          link.personId,
          link.fullName,
        ],
      );
      await insertPhotos(tx, 'request', communityId, rows[0].id, photos);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'request.create',
        entity: 'request',
        entityId: rows[0].id,
        detail: { requestId: rows[0].id, lotId: input.lotId, category: input.category, photos: photos.length },
      });
      return forResident(await requestDetail(tx, rows[0].id));
    });
  }

  /** Lo pendiente (el más viejo primero, como una fila de espera) o todo, con lo pendiente arriba. */
  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query() query: unknown,
  ) {
    await this.access.assert(user, 'requests.manage', communityId);
    const { status } = parseBody(listSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<RequestView>(
        status === 'pending'
          ? `select * from (${REQUEST_SELECT}) x where status in ('open', 'in_progress')
              order by "createdAt", id limit 500`
          : `select * from (${REQUEST_SELECT}) x
              order by (status in ('open', 'in_progress')) desc, "createdAt" desc, id limit 200`,
      );
      return rows;
    });
  }

  /** Los pedidos de las UF donde la persona es residente vigente, el más nuevo primero. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'requests.create', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<RequestView>(
        `${REQUEST_SELECT}
          where r.lot_id in (select k.lot_id from persons p join lot_links k on k.person_id = p.id
                              where p.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
          order by r.created_at desc, r.id
          limit 100`,
        [user.id, RESIDENT_KINDS],
      );
      return rows.map(forResident);
    });
  }

  /** Los plazos de respuesta por tipo. Los lee quien atiende pedidos. */
  @Get('response-deadlines')
  async deadlines(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'requests.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ settings: unknown }>('select settings from communities where id = $1', [
        communityId,
      ]);
      return { hours: responseDeadlinesOf(rows[0]?.settings) };
    });
  }

  /** Los cambia la administración: es una regla del barrio. Lo que no se manda queda como estaba. */
  @Put('response-deadlines')
  async saveDeadlines(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'community.configure', communityId);
    const { hours: sent } = parseBody(deadlinesSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      // Con la fila tomada, dos cambios a la vez no se pisan.
      const { rows } = await tx.query<{ settings: unknown }>(
        'select settings from communities where id = $1 for update',
        [communityId],
      );
      const before = responseDeadlinesOf(rows[0].settings);
      const after = { ...before } as ResponseDeadlines;
      for (const category of REQUEST_CATEGORIES) {
        const value = (sent as Record<string, number | null | undefined>)[category];
        if (value !== undefined) after[category] = value;
      }
      const changed = Object.fromEntries(
        REQUEST_CATEGORIES.filter((c) => before[c] !== after[c]).map((c) => [
          `deadline_${c}`,
          { from: before[c], to: after[c] },
        ]),
      );
      await tx.query('update communities set settings = $2 where id = $1', [
        communityId,
        JSON.stringify(withResponseDeadlines(rows[0].settings, after)),
      ]);
      if (Object.keys(changed).length > 0) {
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'request.deadlines',
          entity: 'community',
          entityId: communityId,
          detail: { changed },
        });
      }
      return { hours: after };
    });
  }

  /** Quiénes atienden pedidos en el barrio, para elegir a quién asignarle uno. */
  @Get('assignees')
  async assignees(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'requests.manage', communityId);
    const rows = await assignableIn(this.db, communityId);
    return rows.sort((a, b) => a.fullName.localeCompare(b.fullName, 'es'));
  }

  /** Asigna el pedido a una persona que atiende pedidos, o lo deja sin asignar. Vale lo último. */
  @Put(':requestId/assignment')
  async assign(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'requests.manage', communityId);
    const { userId } = parseBody(assignSchema, body);
    const assignee = userId ? (await assignableIn(this.db, communityId)).find((p) => p.id === userId) : null;
    if (userId && !assignee) throw new BadRequestException('Esa persona no atiende pedidos en este barrio.');
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ status: string }>(
        `select ${STATUS_OF('r')} as status from requests r where r.id = $1`,
        [requestId],
      );
      if (!rows[0]) throw new NotFoundException('El pedido no existe en este barrio.');
      if (CLOSED.includes(rows[0].status)) {
        throw new ConflictException('El pedido está cerrado: reabrilo para asignarlo.');
      }
      await tx.query(
        `insert into request_assignments (community_id, request_id, assignee_id, assignee_name, assigned_by, assigned_by_name)
         values ($1, $2, $3, $4, $5, $6)`,
        [communityId, requestId, assignee?.id ?? null, assignee?.fullName ?? null, user.id, user.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'request.assign',
        entity: 'request',
        entityId: requestId,
        detail: assignee ? { requestId, assignedUserId: assignee.id } : { requestId },
      });
      const view = await requestDetail(tx, requestId);
      if (assignee && assignee.id !== user.id) {
        this.push.notifyAfter(tx, [assignee.id], {
          title: 'Te asignaron un pedido',
          body: `UF ${view.lotCode}: «${view.title}».`,
          url: `/b/${communityId}/pedidos/${requestId}`,
          tag: `pedido-${requestId}`,
          topic: 'requests',
        });
      }
      return view;
    });
  }

  @Get(':requestId')
  async detail(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    const granted = await this.access.assertAny(user, ['requests.manage', 'requests.create'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireVisible(tx, user, granted, requestId);
      const view = await requestDetail(tx, requestId);
      return granted.has('requests.manage') ? view : forResident(view);
    });
  }

  /** Una foto del pedido. La ven quienes ven el pedido. */
  @Get(':requestId/photos/:position')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Param('position', ParseIntPipe) position: number,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(user, ['requests.manage', 'requests.create'], communityId);
    checkPosition(position, 'pedido');
    const content = await this.db.withCommunity(communityId, async (tx) => {
      await requireVisible(tx, user, granted, requestId);
      return photoAt(tx, 'request', requestId, position);
    });
    if (!content) throw new NotFoundException('Ese pedido no tiene esa foto.');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  /** Una foto de un mensaje del pedido. La ven quienes ven el pedido. */
  @Get(':requestId/updates/:updateId/photos/:position')
  @Header('Cache-Control', 'private, no-store')
  async updatePhoto(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @Param('position', ParseIntPipe) position: number,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(user, ['requests.manage', 'requests.create'], communityId);
    checkPosition(position, 'mensaje');
    const content = await this.db.withCommunity(communityId, async (tx) => {
      await requireVisible(tx, user, granted, requestId);
      const { rows } = await tx.query('select 1 from request_updates where id = $1 and request_id = $2', [
        updateId,
        requestId,
      ]);
      return rows[0] ? photoAt(tx, 'update', updateId, position) : null;
    });
    if (!content) throw new NotFoundException('Ese mensaje no tiene esa foto.');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  @Post(':requestId/updates')
  @HttpCode(201)
  async update(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() body: unknown,
  ) {
    const granted = await this.access.assertAny(user, ['requests.manage', 'requests.create'], communityId);
    const input = parseBody(updateSchema, body);
    const photos = parsePhotos(input.photos);
    return this.db.withCommunity(communityId, async (tx) => {
      const link = await requireVisible(tx, user, granted, requestId);
      const fromStaff = granted.has('requests.manage');
      // El vecino firma con su nombre del padrón, igual que al abrir el pedido.
      const authorName = fromStaff || !link ? user.fullName : link.fullName;
      if (input.status && !fromStaff) {
        throw new ForbiddenException('Solo la administración cambia el estado de un pedido.');
      }
      // Ordena los mensajes de un mismo pedido: nadie escribe sobre un pedido que se acaba de cerrar.
      await lock(tx, `request:${requestId}`);
      const { rows } = await tx.query<{ status: string }>(
        `select ${STATUS_OF('r')} as status from requests r where r.id = $1`,
        [requestId],
      );
      const reopens = input.status !== undefined && !CLOSED.includes(input.status);
      if (CLOSED.includes(rows[0].status) && !reopens) {
        throw new ConflictException('El pedido está cerrado: abrí uno nuevo.');
      }
      const { rows: inserted } = await tx.query<{ id: string }>(
        `insert into request_updates (community_id, request_id, message, status_to, from_staff, author_user, author_name)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [communityId, requestId, input.message, input.status ?? null, fromStaff, user.id, authorName],
      );
      await insertPhotos(tx, 'update', communityId, inserted[0].id, photos);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'request.update',
        entity: 'request',
        entityId: requestId,
        detail: { requestId, status: input.status ?? null, photos: photos.length },
      });
      if (fromStaff) {
        const { rows: about } = await tx.query<{ lotId: string; title: string; createdBy: string }>(
          'select lot_id as "lotId", title, created_by as "createdBy" from requests where id = $1',
          [requestId],
        );
        const state = input.status ? ` (${REQUEST_STATUS_TEXT[input.status] ?? input.status})` : '';
        // Solo si quien lo abrió sigue siendo residente de la UF: si no, ya no lo ve.
        const stillResident = (await residentUsers(tx, communityId, [about[0].lotId])).includes(about[0].createdBy);
        this.push.notifyAfter(tx, stillResident ? [about[0].createdBy] : [], {
          title: `Te respondieron${state}`,
          body: `«${about[0].title}»: ${input.message.length > 120 ? `${input.message.slice(0, 117)}…` : input.message}`,
          url: `/b/${communityId}/pedidos/${requestId}`,
          tag: `pedido-${requestId}`,
          topic: 'requests',
        });
      }
      const view = await requestDetail(tx, requestId);
      return fromStaff ? view : forResident(view);
    });
  }
}

/** Las cuentas activas con un rol del barrio que atiende pedidos. */
async function assignableIn(db: Database, communityId: string) {
  // Quien tiene «Atender pedidos» en este barrio, con los permisos que ajustó el barrio.
  const roles = await rolesWith(db, communityId, ['requests.manage']);
  const { rows } = await db.query<{ id: string; fullName: string; role: string }>(
    `select distinct on (u.id) u.id, u.full_name as "fullName", ra.role
       from role_assignments ra join users u on u.id = ra.user_id
      where ra.community_id = $1 and ra.role = any($2::text[]) and u.is_active
      order by u.id, array_position($2::text[], ra.role::text)`,
    [communityId, roles],
  );
  return rows;
}

/** Quien atiende pedidos ve todos; un vecino, solo los de las UF donde es residente vigente. */
async function requireVisible(tx: Tx, user: AuthUser, granted: Set<string>, requestId: string) {
  const { rows } = await tx.query<{ lotId: string }>('select lot_id as "lotId" from requests where id = $1', [
    requestId,
  ]);
  const link = rows[0] ? await residentLink(tx, user.id, rows[0].lotId) : null;
  if (!rows[0] || (!granted.has('requests.manage') && !link)) {
    throw new NotFoundException('El pedido no existe en este barrio.');
  }
  return link;
}

async function requestDetail(tx: Tx, id: string) {
  const { rows } = await tx.query<RequestView>(`${REQUEST_SELECT} where r.id = $1`, [id]);
  const updates = await tx.query(
    `select u.id, u.message, u.status_to as status, u.from_staff as "fromStaff", u.author_name as "authorName",
            u.created_at as "createdAt", ${photoCount('update', 'u')} as photos
       from request_updates u where u.request_id = $1 order by u.created_at, u.id`,
    [id],
  );
  return { ...rows[0], updates: updates.rows };
}
