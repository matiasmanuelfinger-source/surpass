import {
  BadRequestException,
  Body,
  Controller,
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
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { TODAY } from '../guard/guard-data';
import { attachmentName, parseDocument } from '../insurance/insurance-documents.controller';
import { samePersonAs } from './person-merge';
import { READ, WRITE, isoDate } from './registry.controller';

const PERSON_NOT_FOUND = 'La persona no existe en este barrio';

const documentSchema = z
  .object({
    kind: z.enum(['background_check', 'driver_license', 'monotributo'], { message: 'Elegí qué papel es' }),
    issuedOn: isoDate.nullish(),
    validUntil: isoDate.nullish(),
    file: z.string().max(3_000_000),
    fileName: optionalText(200),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.kind === 'background_check' && !v.issuedOn) {
      ctx.addIssue({ code: 'custom', path: ['issuedOn'], message: 'Cargá la fecha en que se emitió el certificado' });
    }
    if (v.kind !== 'background_check' && !v.validUntil) {
      ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'Cargá hasta cuándo vale' });
    }
  });

const noteSchema = z
  .object({
    rating: z.enum(['good', 'fair', 'bad'], { message: 'Elegí bien, regular o mal' }),
    note: z.string({ message: 'Contá qué pasó' }).trim().min(1, 'Contá qué pasó').max(500, 'La nota puede tener hasta 500 letras'),
  })
  .strict();

const DOCUMENT_SELECT = `
  select d.id, d.kind, to_char(d.issued_on, 'YYYY-MM-DD') as "issuedOn", to_char(d.valid_until, 'YYYY-MM-DD') as "validUntil",
         d.file_name as "fileName", d.content_type as "contentType", octet_length(d.content) as size,
         d.uploaded_by_name as "uploadedBy", d.uploaded_at as "uploadedAt",
         case when d.valid_until < ${TODAY} then 'expired' else 'valid' end as state
    from person_documents d`;
const NOTE_SELECT = `
  select n.id, n.rating, n.note, n.author_name as "authorName", n.created_at as "createdAt" from person_notes n`;

/** Quién anota el comportamiento: la administración y la guardia, que es la que lo ve. */
const NOTE_WRITERS = [WRITE, 'movements.register'] as const;

/**
 * Ficha de terceros del padrón: los papeles que pide el barrio (antecedentes, licencia,
 * monotributo) en PDF o foto y las notas de comportamiento. Nada se edita ni se borra.
 */
@Controller('communities/:communityId')
export class ThirdPartyController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get('persons/:personId/documents')
  async documents(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ) {
    await this.access.assertAny(user, READ, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requirePerson(tx, personId);
      const { rows } = await tx.query(
        `${DOCUMENT_SELECT} where ${samePersonAs('d.person_id', '$1::uuid')}
          order by d.kind, coalesce(d.issued_on, d.valid_until) desc, d.uploaded_at desc, d.id`,
        [personId],
      );
      return rows;
    });
  }

  @Post('persons/:personId/documents')
  async uploadDocument(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(documentSchema, body);
    const file = parseDocument(input.file);
    const issuedOn = input.kind === 'background_check' ? (input.issuedOn ?? null) : null;
    const validUntil = input.kind === 'background_check' ? null : (input.validUntil ?? null);
    return this.db.withCommunity(communityId, async (tx) => {
      await requirePerson(tx, personId);
      if (issuedOn) {
        const future = await tx.query<{ future: boolean }>(`select $1::date > ${TODAY} as future`, [issuedOn]);
        if (future.rows[0].future) {
          throw new BadRequestException({
            message: 'Datos inválidos',
            errors: [{ field: 'issuedOn', message: 'El certificado no puede tener fecha de mañana en adelante' }],
          });
        }
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into person_documents (community_id, person_id, kind, issued_on, valid_until, file_name, content_type,
                                       content, uploaded_by, uploaded_by_name)
         select $1, $2, $3, $4, $5, $6, $7, $8, u.id, u.full_name from users u where u.id = $9
         returning id`,
        [communityId, personId, input.kind, issuedOn, validUntil, input.fileName, file.contentType, file.bytes, user.id],
      );
      const id = rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'person.document_upload',
        entity: 'person',
        entityId: personId,
        detail: { documentId: id, kind: input.kind, issuedOn, validUntil },
      });
      return (await tx.query(`${DOCUMENT_SELECT} where d.id = $1`, [id])).rows[0];
    });
  }

  @Get('person-documents/:documentId/file')
  @Header('Cache-Control', 'private, no-store')
  async file(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ): Promise<StreamableFile> {
    await this.access.assertAny(user, READ, communityId);
    const doc = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer; content_type: string; file_name: string | null; kind: string }>(
        'select content, content_type, file_name, kind from person_documents where id = $1',
        [documentId],
      );
      return rows[0];
    });
    if (!doc) throw new NotFoundException('Ese archivo no existe.');
    const fallback = `${doc.kind === 'background_check' ? 'antecedentes' : doc.kind === 'driver_license' ? 'licencia' : 'monotributo'}.${doc.content_type === 'application/pdf' ? 'pdf' : 'jpg'}`;
    return new StreamableFile(doc.content, {
      type: doc.content_type,
      disposition: `inline; filename="${attachmentName(doc.file_name, fallback)}"`,
    });
  }

  @Get('persons/:personId/notes')
  async notes(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ) {
    await this.access.assertAny(user, READ, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requirePerson(tx, personId);
      const { rows } = await tx.query(
        `${NOTE_SELECT} where ${samePersonAs('n.person_id', '$1::uuid')} order by n.created_at desc, n.id desc limit 100`,
        [personId],
      );
      return rows;
    });
  }

  @Post('persons/:personId/notes')
  async addNote(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() body: unknown,
  ) {
    await this.access.assertAny(user, [...NOTE_WRITERS], communityId);
    const input = parseBody(noteSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requirePerson(tx, personId);
      const { rows } = await tx.query<{ id: string }>(
        `insert into person_notes (community_id, person_id, rating, note, author_id, author_name)
         select $1, $2, $3, $4, u.id, u.full_name from users u where u.id = $5 returning id`,
        [communityId, personId, input.rating, input.note, user.id],
      );
      // El texto puede decir cosas de la persona: la auditoría guarda solo el semáforo.
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'person.note',
        entity: 'person',
        entityId: personId,
        detail: { rating: input.rating },
      });
      return (await tx.query(`${NOTE_SELECT} where n.id = $1`, [rows[0].id])).rows[0];
    });
  }
}

async function requirePerson(tx: Tx, personId: string): Promise<void> {
  const { rows } = await tx.query('select 1 from persons where id = $1', [personId]);
  if (!rows[0]) throw new NotFoundException(PERSON_NOT_FOUND);
}
