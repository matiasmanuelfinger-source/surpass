import {
  Body,
  Controller,
  Delete,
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
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { MAX_FACE_PHOTO_BYTES } from '../devices/face-roster';
import { parsePhotoUpTo } from '../guard/photo';
import { READ, WRITE } from './registry.controller';

const photoSchema = z.object({ photo: z.string().max(400_000) }).strict();

const PERSON_NOT_FOUND = 'La persona no existe en este barrio';

export const PHOTO_SELECT = `select ph.id, ph.uploaded_by_name as "uploadedBy", ph.uploaded_at as "uploadedAt"
                               from person_photos ph`;

/**
 * Foto de una persona del padrón para los terminales faciales. La carga y la quita quien corrige
 * el padrón; la ve también la guardia, para reconocer a quien llega. Hay una sola por persona:
 * cambiarla reemplaza la anterior y quitarla la borra, porque es un dato biométrico.
 */
@Controller('communities/:communityId/persons/:personId/photo')
export class PersonPhotoController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Post()
  async upload(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const { photo } = parseBody(photoSchema, body);
    const bytes = parsePhotoUpTo(photo, MAX_FACE_PHOTO_BYTES);
    return this.db.withCommunity(communityId, async (tx) => {
      const fullName = await lockPerson(tx, personId);
      const replaced = await tx.query('delete from person_photos where person_id = $1', [personId]);
      const { rows } = await tx.query<{ id: string }>(
        `insert into person_photos (community_id, person_id, content, uploaded_by, uploaded_by_name)
         select $1, $2, $3, u.id, u.full_name from users u where u.id = $4
         returning id`,
        [communityId, personId, bytes, user.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'person.photo_upload',
        entity: 'person',
        entityId: personId,
        detail: { fullName, replaced: (replaced.rowCount ?? 0) > 0 },
      });
      return (await tx.query(`${PHOTO_SELECT} where ph.id = $1`, [rows[0].id])).rows[0];
    });
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async file(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ): Promise<StreamableFile> {
    await this.access.assertAny(user, READ, communityId);
    const content = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer }>('select content from person_photos where person_id = $1', [
        personId,
      ]);
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException('Esa persona no tiene foto cargada.');
    return new StreamableFile(content, { type: 'image/jpeg', disposition: 'inline; filename="foto.jpg"' });
  }

  @Delete()
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ) {
    await this.access.assert(user, WRITE, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const fullName = await lockPerson(tx, personId);
      const { rowCount } = await tx.query('delete from person_photos where person_id = $1', [personId]);
      if (!rowCount) throw new NotFoundException('Esa persona no tiene foto cargada.');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'person.photo_remove',
        entity: 'person',
        entityId: personId,
        detail: { fullName },
      });
      return { removed: true };
    });
  }
}

/** La persona, trabada para que dos cargas a la vez no dejen dos fotos. */
async function lockPerson(tx: Tx, personId: string): Promise<string> {
  const { rows } = await tx.query<{ full_name: string }>('select full_name from persons where id = $1 for update', [
    personId,
  ]);
  if (!rows[0]) throw new NotFoundException(PERSON_NOT_FOUND);
  return rows[0].full_name;
}
