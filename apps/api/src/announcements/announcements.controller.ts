import { AnnouncementNotices } from '../push/announcement-notices';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Header,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { parseDocument } from '../insurance/insurance-documents.controller';

const FEED_LIMIT = 50;
const MANAGE_LIMIT = 200;

const announcementSchema = z
  .object({
    title: z.string().trim().min(1, 'Ponele un título').max(120),
    body: z.string().trim().min(1, 'Escribí el comunicado').max(5000),
    /** Sin fecha se publica en el momento. */
    publishAt: z.string().datetime({ offset: true, message: 'Esa fecha no es válida' }).optional(),
    /** Un PDF o una foto JPEG, como data URL, de hasta 2 MB. */
    file: z.string().max(3_000_000).optional(),
    fileName: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((input) => input.fileName === undefined || input.file !== undefined, {
    message: 'Elegí el archivo para adjuntar.',
    path: ['file'],
  });

/** Lo que se dice del adjunto en las listas: nombre, tipo y tamaño, sin el archivo. */
const ATTACHMENT = `(select json_build_object('fileName', t.file_name, 'contentType', t.content_type,
                                 'size', octet_length(t.content))
     from announcement_attachments t where t.announcement_id = a.id)`;

/** Lo ven los vecinos: ya llegó su fecha y nadie lo retiró. */
const VISIBLE = `a.publish_at <= now()
  and not exists (select 1 from announcement_withdrawals w where w.announcement_id = a.id)`;

const FEED_SELECT = `select a.id, a.title, a.body, a.publish_at as "publishedAt", r.read_at as "readAt",
       ${ATTACHMENT} as attachment
  from announcements a left join announcement_reads r on r.announcement_id = a.id and r.user_id = $1
 where ${VISIBLE}`;

interface ManagedRow {
  id: string;
  title: string;
  body: string;
  authorName: string;
  createdAt: Date;
  publishAt: Date;
  state: 'scheduled' | 'published' | 'withdrawn';
  withdrawnBy: string | null;
  withdrawnAt: Date | null;
  reads: number;
  attachment: { fileName: string | null; contentType: string; size: number } | null;
}

/** El estado no se guarda: sale de la fecha y del retiro, con el reloj de la base. */
const MANAGED_SELECT = `select a.id, a.title, a.body, a.author_name as "authorName", a.created_at as "createdAt",
       a.publish_at as "publishAt",
       case when w.announcement_id is not null then 'withdrawn' when a.publish_at > now() then 'scheduled' else 'published' end as state,
       w.withdrawn_by_name as "withdrawnBy", w.withdrawn_at as "withdrawnAt",
       (select count(*)::int from announcement_reads r where r.announcement_id = a.id) as reads,
       ${ATTACHMENT} as attachment
  from announcements a left join announcement_withdrawals w on w.announcement_id = a.id`;

const toManaged = ({ withdrawnBy, withdrawnAt, ...row }: ManagedRow) => ({
  ...row,
  withdrawn: withdrawnBy === null ? null : { by: withdrawnBy, at: withdrawnAt },
});

async function findManaged(tx: Tx, id: string) {
  const { rows } = await tx.query<ManagedRow>(`${MANAGED_SELECT} where a.id = $1`, [id]);
  return rows[0] ? toManaged(rows[0]) : null;
}

/**
 * Vecinos con cuenta en el barrio: quienes pueden leer un comunicado. La UF de cada uno sale
 * de sus vínculos vigentes en el padrón.
 */
async function audience(tx: Tx, communityId: string) {
  const { rows } = await tx.query<{ userId: string; name: string; lots: string[] }>(
    `select u.id as "userId", u.full_name as name,
            coalesce((select array_agg(distinct l.code order by l.code)
                        from persons p join lot_links k on k.person_id = p.id join lots l on l.id = k.lot_id
                       where p.user_id = u.id and k.kind = any($2::text[]) and ${linkIsCurrent('k')}), '{}') as lots
       from users u
      where u.is_active and u.password_hash is not null
        and exists (select 1 from role_assignments ra
                     where ra.user_id = u.id and ra.community_id = $1 and ra.role = any($2::text[]))
      order by lower(u.full_name), u.id`,
    [communityId, RESIDENT_KINDS],
  );
  return rows;
}

/**
 * Comunicados de la administración a los vecinos. Un comunicado no se edita: si tiene un error
 * se retira y se publica otro. Leerlo deja una constancia por vecino.
 */
@Controller('communities/:communityId/announcements')
export class AnnouncementsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly notices: AnnouncementNotices,
  ) {}

  @Post()
  async publish(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'announcements.publish', communityId);
    const input = parseBody(announcementSchema, body);
    const scheduled = input.publishAt !== undefined;
    const file = input.file === undefined ? null : parseDocument(input.file);

    return this.db.withCommunity(communityId, async (tx) => {
      if (scheduled) {
        const { rows } = await tx.query<{ past: boolean; far: boolean }>(
          `select $1::timestamptz <= now() as past, $1::timestamptz > now() + interval '1 year' as far`,
          [input.publishAt],
        );
        if (rows[0].past) throw new BadRequestException('Esa fecha ya pasó. Para publicarlo ahora, no le pongas fecha.');
        if (rows[0].far) throw new BadRequestException('Un comunicado se programa hasta con un año de anticipación.');
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into announcements (community_id, author_user_id, author_name, title, body, publish_at)
         values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now())) returning id`,
        [communityId, user.id, user.fullName, input.title, input.body, input.publishAt ?? null],
      );
      if (file) {
        await tx.query(
          `insert into announcement_attachments (announcement_id, community_id, file_name, content_type, content)
           values ($1, $2, $3, $4, $5)`,
          [rows[0].id, communityId, input.fileName ?? null, file.contentType, file.bytes],
        );
      }
      const attachment = file ? { attachment: input.fileName ?? 'Sin nombre' } : {};
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'announcement.create',
        entity: 'announcement',
        entityId: rows[0].id,
        detail: scheduled ? { scheduled, publishAt: input.publishAt, ...attachment } : { scheduled, ...attachment },
      });
      // Uno programado avisa al publicarse (`AnnouncementNotices`); uno de ahora, enseguida.
      if (!scheduled) await this.notices.announce(tx, communityId, rows[0].id);
      return findManaged(tx, rows[0].id);
    });
  }

  /** Comunicados para el vecino: los publicados de su barrio, lo más nuevo primero. */
  @Get()
  async feed(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${FEED_SELECT} order by a.publish_at desc, a.id desc limit ${FEED_LIMIT}`, [user.id]);
      return { announcements: rows, unread: await this.unread(tx, user.id) };
    });
  }

  /** Para el inicio del portal: cuántos le faltan leer y cuál es el último. */
  @Get('summary')
  async summary(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `select a.id, a.title, a.publish_at as "publishedAt", r.read_at as "readAt"
           from announcements a left join announcement_reads r on r.announcement_id = a.id and r.user_id = $1
          where ${VISIBLE} order by a.publish_at desc, a.id desc limit 1`,
        [user.id],
      );
      return { unread: await this.unread(tx, user.id), latest: rows[0] ?? null };
    });
  }

  /** Todo lo que escribió la administración, con su estado y cuántos vecinos lo leyeron. */
  @Get('manage')
  async manage(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'announcements.publish', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<ManagedRow>(`${MANAGED_SELECT} order by a.publish_at desc, a.id desc limit ${MANAGE_LIMIT}`);
      return { announcements: rows.map(toManaged), audience: (await audience(tx, communityId)).length };
    });
  }

  /**
   * El adjunto: lo baja el vecino si el comunicado ya salió y sigue publicado, y quien publica
   * siempre. Solo por la API y sin guardarse en el navegador.
   */
  @Get(':announcementId/attachment')
  @Header('Cache-Control', 'private, no-store')
  async attachment(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const can = await this.access.assertAny(user, ['announcements.publish', 'movements.view_own_lot'], communityId);
    const manager = can.has('announcements.publish');
    const file = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer; contentType: string; fileName: string | null; title: string }>(
        `select t.content, t.content_type as "contentType", t.file_name as "fileName", a.title
           from announcement_attachments t join announcements a on a.id = t.announcement_id
          where a.id = $1 and ($2::boolean or (${VISIBLE}))`,
        [announcementId, manager],
      );
      return rows[0];
    });
    if (!file) throw new NotFoundException('Ese comunicado no tiene adjunto.');
    const extension = file.contentType === 'application/pdf' ? 'pdf' : 'jpg';
    const name = (file.fileName ?? `${file.title}.${extension}`).replace(/["\\\r\n]/g, '');
    const ascii = name.replace(/[^\x20-\x7e]/g, '_');
    res.setHeader('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return new StreamableFile(file.content, { type: file.contentType });
  }

  @Get(':announcementId/reads')
  async reads(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
  ) {
    await this.access.assert(user, 'announcements.publish', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      if (!(await findManaged(tx, announcementId))) throw new NotFoundException('Ese comunicado no existe.');
      const read = await tx.query<{ userId: string; readAt: Date }>(
        'select user_id as "userId", read_at as "readAt" from announcement_reads where announcement_id = $1 order by read_at, user_id',
        [announcementId],
      );
      const people = await audience(tx, communityId);
      const byUser = new Map(people.map((person) => [person.userId, person]));
      const readBy = new Set(read.rows.map((row) => row.userId));
      // Quien lo leyó y después dejó de ser vecino sigue figurando, con su nombre.
      const former = await tx.query<{ id: string; name: string }>(
        'select id, full_name as name from users where id = any($1::uuid[])',
        [read.rows.filter((row) => !byUser.has(row.userId)).map((row) => row.userId)],
      );
      const formerName = new Map(former.rows.map((row) => [row.id, row.name]));
      return {
        readers: read.rows.map((row) => ({
          name: byUser.get(row.userId)?.name ?? formerName.get(row.userId) ?? '',
          lots: byUser.get(row.userId)?.lots ?? [],
          readAt: row.readAt,
        })),
        pending: people.filter((person) => !readBy.has(person.userId)).map(({ name, lots }) => ({ name, lots })),
      };
    });
  }

  /** Constancia de lectura del vecino. Vale la primera: repetirla no cambia nada. */
  @Post(':announcementId/read')
  @HttpCode(200)
  async read(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
  ) {
    await this.access.assert(user, 'movements.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const visible = await tx.query(`select 1 from announcements a where a.id = $1 and ${VISIBLE}`, [announcementId]);
      if (visible.rows.length === 0) throw new NotFoundException('Ese comunicado no existe.');
      const inserted = await tx.query<{ readAt: Date }>(
        `insert into announcement_reads (announcement_id, user_id, community_id) values ($1, $2, $3)
         on conflict (announcement_id, user_id) do nothing returning read_at as "readAt"`,
        [announcementId, user.id, communityId],
      );
      if (inserted.rows[0]) {
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'announcement.read',
          entity: 'announcement',
          entityId: announcementId,
        });
        return inserted.rows[0];
      }
      const existing = await tx.query<{ readAt: Date }>(
        'select read_at as "readAt" from announcement_reads where announcement_id = $1 and user_id = $2',
        [announcementId, user.id],
      );
      return existing.rows[0];
    });
  }

  @Post(':announcementId/withdraw')
  @HttpCode(200)
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
  ) {
    await this.access.assert(user, 'announcements.publish', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      if (!(await findManaged(tx, announcementId))) throw new NotFoundException('Ese comunicado no existe.');
      const { rows } = await tx.query(
        `insert into announcement_withdrawals (announcement_id, community_id, withdrawn_by_user_id, withdrawn_by_name)
         values ($1, $2, $3, $4) on conflict (announcement_id) do nothing returning announcement_id`,
        [announcementId, communityId, user.id, user.fullName],
      );
      if (rows.length === 0) throw new ConflictException('Ese comunicado ya está retirado.');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'announcement.withdraw',
        entity: 'announcement',
        entityId: announcementId,
      });
      return findManaged(tx, announcementId);
    });
  }

  private async unread(tx: Tx, userId: string): Promise<number> {
    const { rows } = await tx.query<{ n: number }>(
      `select count(*)::int as n from announcements a
        where ${VISIBLE} and not exists (select 1 from announcement_reads r where r.announcement_id = a.id and r.user_id = $1)`,
      [userId],
    );
    return rows[0].n;
  }
}
