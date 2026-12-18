import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseIntPipe,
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
import { parseBody } from '../common/http';
import { Database } from '../db/database';
import { TIME_ZONE, TODAY, requireOpenShift } from '../guard/guard-data';
import { parsePhoto } from '../guard/photo';
import { DEFAULT_DAYS, GUARD_WINDOW_HOURS, KINDS, MAX_LISTED, MAX_PHOTOS, WRITABLE_KINDS, findEntries, insertEntry } from './logbook-data';

/** Lee el libro quien lo escribe (la guardia) y quien ve todo lo que pasa en el barrio. */
const READ: Action[] = ['logbook.write', 'movements.view_all'];

const entrySchema = z
  .object({
    kind: z.enum(WRITABLE_KINDS).default('general'),
    body: z.string().trim().min(1, 'Escribí la novedad').max(2000),
    photos: z.array(z.string()).max(MAX_PHOTOS, `Hasta ${MAX_PHOTOS} fotos por novedad`).default([]),
  })
  .strict();

const listSchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    postId: z.string().uuid().optional(),
    kind: z.enum(KINDS).optional(),
  })
  .refine((q) => (q.from === undefined) === (q.to === undefined), { path: ['to'], message: 'Indicá desde y hasta' })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, { path: ['to'], message: 'El período está al revés' });

/**
 * Libro de novedades de la guardia. Se escribe durante un turno y no se corrige: para aclarar
 * algo se escribe otra novedad. La nota de traspaso se deja al cerrar el turno (`ShiftsController`).
 */
@Controller('communities/:communityId/logbook')
export class LogbookController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Post('entries')
  async create(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'logbook.write', communityId);
    const input = parseBody(entrySchema, body);
    const photos = input.photos.map(parsePhoto);

    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const id = await insertEntry(tx, {
        communityId,
        shiftId: shift.id,
        guardPostId: shift.guardPostId,
        authorUserId: user.id,
        authorName: user.fullName,
        kind: input.kind,
        body: input.body,
      });
      for (const [index, content] of photos.entries()) {
        await tx.query('insert into logbook_photos (community_id, entry_id, position, content) values ($1, $2, $3, $4)', [
          communityId,
          id,
          index + 1,
          content,
        ]);
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'logbook.create',
        entity: 'logbook_entry',
        entityId: id,
        detail: { kind: input.kind, photos: photos.length },
      });
      return (await findEntries(tx, 'e.id = $1', [id], ''))[0];
    });
  }

  /**
   * Quien ve todo el barrio elige el período (sin elegir, la última semana). La guardia lee las
   * últimas 48 horas de todos los puestos, con su turno abierto. Lo más nuevo va primero.
   */
  @Get('entries')
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    const granted = await this.access.assertAny(user, READ, communityId);
    const input = parseBody(listSchema, query);
    const seesAll = granted.has('movements.view_all');
    if (!seesAll && input.from !== undefined) {
      throw new ForbiddenException(`Desde el puesto se ven las novedades de las últimas ${GUARD_WINDOW_HOURS} horas.`);
    }

    return this.db.withCommunity(communityId, async (tx) => {
      const params: unknown[] = [];
      const param = (value: unknown) => `$${params.push(value)}`;
      const where: string[] = [];
      if (seesAll) {
        const from = input.from === undefined ? `(${TODAY} - ${DEFAULT_DAYS - 1})` : `${param(input.from)}::date`;
        const to = input.to === undefined ? TODAY : `${param(input.to)}::date`;
        where.push(`e.created_at >= (${from}::timestamp at time zone '${TIME_ZONE}')`);
        where.push(`e.created_at < ((${to} + 1)::timestamp at time zone '${TIME_ZONE}')`);
      } else {
        await requireOpenShift(tx, user.id);
        where.push(`e.created_at > now() - make_interval(hours => ${GUARD_WINDOW_HOURS})`);
      }
      if (input.postId) where.push(`e.guard_post_id = ${param(input.postId)}`);
      if (input.kind) where.push(`e.kind = ${param(input.kind)}`);

      const condition = where.join(' and ');
      const entries = await findEntries(tx, condition, params, `order by e.created_at desc, e.id desc limit ${MAX_LISTED}`);
      const total = await tx.query<{ n: number }>(`select count(*)::int as n from logbook_entries e where ${condition}`, params);
      const posts = await tx.query(
        `select p.id, p.name, g.name as "gateName" from guard_posts p join gates g on g.id = p.gate_id order by g.name, p.name, p.id`,
      );
      return { entries, total: total.rows[0].n, posts: posts.rows };
    });
  }

  @Get('entries/:entryId/photos/:position')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Param('position', ParseIntPipe) position: number,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(user, READ, communityId);
    if (position < 1 || position > MAX_PHOTOS) throw new BadRequestException(`Una novedad lleva hasta ${MAX_PHOTOS} fotos`);
    const seesAll = granted.has('movements.view_all');
    const content = await this.db.withCommunity(communityId, async (tx) => {
      if (!seesAll) await requireOpenShift(tx, user.id);
      const { rows } = await tx.query<{ content: Buffer }>(
        `select ph.content from logbook_photos ph join logbook_entries e on e.id = ph.entry_id
          where ph.entry_id = $1 and ph.position = $2
            and ($3 or e.created_at > now() - make_interval(hours => ${GUARD_WINDOW_HOURS}))`,
        [entryId, position, seesAll],
      );
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException('Esa novedad no tiene esa foto');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }
}
