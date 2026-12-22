import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { parseDocument } from '../insurance/insurance-documents.controller';
import { PushService } from '../push/push.service';
import { residentUsers } from '../push/recipients';

export const DOCUMENT_CATEGORIES = ['rules', 'form', 'meeting_minutes', 'other'] as const;
export const DOCUMENT_AUDIENCES = ['residents', 'staff', 'all'] as const;
type Audience = (typeof DOCUMENT_AUDIENCES)[number];

const required = (max: number, message: string) =>
  z.string({ message }).trim().min(1, message).max(max, `Hasta ${max} caracteres.`);

const uploadSchema = z
  .object({
    title: required(120, 'Escribí el título del documento.'),
    category: z.enum(DOCUMENT_CATEGORIES, { message: 'Elegí qué tipo de documento es.' }),
    audience: z.enum(DOCUMENT_AUDIENCES, { message: 'Elegí para quién es.' }),
    description: optionalText(500),
    file: z.string().max(3_000_000),
    fileName: optionalText(200),
  })
  .strict();
const withdrawSchema = z.object({ reason: required(500, 'Escribí por qué se retira.') }).strict();

const DOCUMENT_SELECT = `
  select d.id, d.title, d.category, d.audience, d.description, d.file_name as "fileName",
         d.content_type as "contentType", octet_length(d.content) as size,
         d.uploaded_by_name as "uploadedBy", d.uploaded_at as "uploadedAt",
         case when w.document_id is null then 'active' else 'withdrawn' end as state,
         w.reason as "withdrawnReason", w.withdrawn_by_name as "withdrawnBy", w.withdrawn_at as "withdrawnAt"
    from community_documents d
    left join community_document_withdrawals w on w.document_id = d.id`;

/** Acciones que dicen de qué lado está quien lee: vecino, o personal y guardia. */
const RESIDENT_SIGN: Action = 'fees.view_own_lot';
const STAFF_SIGNS: Action[] = ['movements.register', 'requests.manage', 'patrols.walk', 'infractions.view_all'];

/**
 * Documentos del barrio: reglamento, formularios, actas de asamblea. La administración los carga y
 * elige para quién son; cada uno lee los suyos. No se editan ni se borran: se retiran con motivo.
 */
@Controller('communities/:communityId/documents')
export class DocumentsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    const audiences = await this.audiencesOf(user, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } =
        audiences === 'manager'
          ? await tx.query(`${DOCUMENT_SELECT} order by (w.document_id is null) desc, d.uploaded_at desc, d.id`)
          : await tx.query(
              `${DOCUMENT_SELECT} where w.document_id is null and d.audience = any($1::text[])
                order by d.uploaded_at desc, d.id`,
              [audiences],
            );
      return rows;
    });
  }

  /** El archivo, solo para quien puede leerlo. No queda copia en el navegador. */
  @Get(':documentId/file')
  @Header('Cache-Control', 'private, no-store')
  async file(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const audiences = await this.audiencesOf(user, communityId);
    const doc = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer; contentType: string; fileName: string | null; title: string }>(
        `select d.content, d.content_type as "contentType", d.file_name as "fileName", d.title
           from community_documents d
          where d.id = $1
            and ($2::boolean or (d.audience = any($3::text[])
                 and not exists (select 1 from community_document_withdrawals w where w.document_id = d.id)))`,
        [documentId, audiences === 'manager', audiences === 'manager' ? [] : audiences],
      );
      return rows[0];
    });
    if (!doc) throw new NotFoundException('Ese documento no existe en este barrio.');
    const extension = doc.contentType === 'application/pdf' ? 'pdf' : 'jpg';
    const name = (doc.fileName ?? `${doc.title}.${extension}`).replace(/["\\\r\n]/g, '');
    res.setHeader('Content-Disposition', `inline; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return new StreamableFile(doc.content, { type: doc.contentType });
  }

  @Post()
  @HttpCode(201)
  async upload(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'documents.manage', communityId);
    const input = parseBody(uploadSchema, body);
    const { contentType, bytes } = parseDocument(input.file);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into community_documents (community_id, title, category, audience, description, file_name, content_type,
                                          content, uploaded_by, uploaded_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [
          communityId,
          input.title,
          input.category,
          input.audience,
          input.description,
          input.fileName,
          contentType,
          bytes,
          user.id,
          user.fullName,
        ],
      );
      const documentId = rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'document.upload',
        entity: 'community_document',
        entityId: documentId,
        detail: { documentId, name: input.title, kind: input.category },
      });
      if (input.audience !== 'staff') {
        this.push.notifyAfter(tx, await residentUsers(tx, communityId), {
          title: 'Documento nuevo del barrio',
          body: input.title,
          url: `/b/${communityId}/documentos`,
          tag: `documento-${documentId}`,
          topic: 'announcements',
        });
      }
      return documentById(tx, documentId);
    });
  }

  @Post(':documentId/withdraw')
  @HttpCode(201)
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'documents.manage', communityId);
    const { reason } = parseBody(withdrawSchema, body ?? {});
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query('select 1 from community_documents where id = $1', [documentId]);
      if (!found.rows[0]) throw new NotFoundException('Ese documento no existe en este barrio.');
      const inserted = await tx.query(
        `insert into community_document_withdrawals (document_id, community_id, reason, withdrawn_by, withdrawn_by_name)
         values ($1, $2, $3, $4, $5) on conflict (document_id) do nothing`,
        [documentId, communityId, reason, user.id, user.fullName],
      );
      if (inserted.rowCount !== 1) throw new ConflictException('Ese documento ya estaba retirado.');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'document.withdraw',
        entity: 'community_document',
        entityId: documentId,
        detail: { documentId, reason },
      });
      return documentById(tx, documentId);
    });
  }

  /** La administración ve todo; los demás, los de todos más los de su lado (vecinos o personal). */
  private async audiencesOf(user: AuthUser, communityId: string): Promise<'manager' | Audience[]> {
    const granted = await this.access.assertAny(user, ['documents.manage', 'documents.view'], communityId);
    if (granted.has('documents.manage')) return 'manager';
    const audiences: Audience[] = ['all'];
    if (await this.access.has(user, RESIDENT_SIGN, communityId)) audiences.push('residents');
    for (const sign of STAFF_SIGNS) {
      if (await this.access.has(user, sign, communityId)) {
        audiences.push('staff');
        break;
      }
    }
    return audiences;
  }
}

async function documentById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${DOCUMENT_SELECT} where d.id = $1`, [id]);
  return rows[0];
}

/** El nombre del archivo sin acentos, para los navegadores que no leen `filename*`. */
function asciiName(name: string): string {
  return name.normalize('NFD').replace(/[^\x20-\x7e]/g, '');
}
