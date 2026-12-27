import {
  BadRequestException,
  Body,
  ConflictException,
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
import { MAX_FACE_PHOTO_BYTES, MIN_FACE_PHOTO_SIDE, faceTerminalsOf, jpegSize } from '../devices/face-roster';
import { parsePhotoUpTo } from '../guard/photo';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';
import { READ, WRITE } from './registry.controller';

/** La versión de la política de privacidad del panel (`/privacidad`); cambia cuando cambia el texto. */
export const PRIVACY_POLICY_VERSION = '2026-12-26';

const consentMessage = (own: boolean) =>
  own
    ? 'Para guardar tu foto tenés que aceptar el consentimiento para usarla en los faciales.'
    : 'Para guardar la foto confirmá que la persona dio su consentimiento para usarla en los faciales.';
const photoSchema = z.object({ photo: z.string().max(400_000), consent: z.boolean().optional() }).strict();

/** La foto del pedido, solo si viene con el consentimiento aceptado. */
function photoWithConsent(body: unknown, own: boolean): string {
  const { photo, consent } = parseBody(photoSchema, body);
  if (consent !== true) throw new BadRequestException(consentMessage(own));
  return photo;
}

const PERSON_NOT_FOUND = 'La persona no existe en este barrio';
const NO_PHOTO = 'Esa persona no tiene foto cargada.';

/**
 * La foto que sirve para un facial: JPEG de hasta 200 KB y con el lado más corto de al menos
 * 320 px. El panel además revisa luz, nitidez y que haya una sola cara antes de mandarla.
 */
export function parseFacePhoto(dataUrl: string): Buffer {
  const bytes = parsePhotoUpTo(dataUrl, MAX_FACE_PHOTO_BYTES);
  const size = jpegSize(bytes);
  if (!size) throw new BadRequestException('La foto tiene que ser una imagen JPEG.');
  if (Math.min(size.width, size.height) < MIN_FACE_PHOTO_SIDE) {
    throw new BadRequestException(
      `La foto es muy chica para que el facial reconozca la cara: tiene que medir al menos ${MIN_FACE_PHOTO_SIDE} px de cada lado.`,
    );
  }
  return bytes;
}

/** Guarda la foto de una persona en lugar de la que tenía, y lo audita. */
export async function savePersonPhoto(
  tx: Tx,
  communityId: string,
  user: AuthUser,
  personId: string,
  bytes: Buffer,
  own: boolean,
) {
  const fullName = await lockPerson(tx, personId);
  const replaced = await tx.query('delete from person_photos where person_id = $1', [personId]);
  const { rows } = await tx.query<{ id: string }>(
    `insert into person_photos (community_id, person_id, content, uploaded_by, uploaded_by_name)
     select $1, $2, $3, u.id, u.full_name from users u where u.id = $4
     returning id`,
    [communityId, personId, bytes, user.id],
  );
  // La constancia del consentimiento, en la misma transacción que la foto.
  await tx.query(
    `insert into face_consents (community_id, person_id, own, given_by, given_by_name, policy_version)
     select $1, $2, $3, u.id, u.full_name, $4 from users u where u.id = $5`,
    [communityId, personId, own, PRIVACY_POLICY_VERSION, user.id],
  );
  await writeAudit(tx, {
    actorUserId: user.id,
    communityId,
    action: 'person.photo_upload',
    entity: 'person',
    entityId: personId,
    detail: { fullName, replaced: (replaced.rowCount ?? 0) > 0, ...(own ? { own: true } : {}) },
  });
  return (await tx.query(`${PHOTO_SELECT} where ph.id = $1`, [rows[0].id])).rows[0];
}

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
    const photo = photoWithConsent(body, false);
    const bytes = parseFacePhoto(photo);
    return this.db.withCommunity(communityId, (tx) => savePersonPhoto(tx, communityId, user, personId, bytes, false));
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
    if (!content) throw new NotFoundException(NO_PHOTO);
    return new StreamableFile(content, { type: 'image/jpeg', disposition: 'inline; filename="foto.jpg"' });
  }

  @Delete()
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ) {
    await this.access.assert(user, WRITE, communityId);
    return this.db.withCommunity(communityId, (tx) => removePersonPhoto(tx, communityId, user, personId, false, NO_PHOTO));
  }
}

/** Borra la foto de una persona (es un dato biométrico: no queda guardada) y lo audita. */
async function removePersonPhoto(tx: Tx, communityId: string, user: AuthUser, personId: string, own: boolean, missing: string) {
  const fullName = await lockPerson(tx, personId);
  const { rowCount } = await tx.query('delete from person_photos where person_id = $1', [personId]);
  if (!rowCount) throw new NotFoundException(missing);
  await writeAudit(tx, {
    actorUserId: user.id,
    communityId,
    action: 'person.photo_remove',
    entity: 'person',
    entityId: personId,
    detail: { fullName, ...(own ? { own: true } : {}) },
  });
  return { removed: true };
}

/** La persona, trabada para que dos cargas a la vez no dejen dos fotos. */
async function lockPerson(tx: Tx, personId: string): Promise<string> {
  const { rows } = await tx.query<{ full_name: string }>('select full_name from persons where id = $1 for update', [
    personId,
  ]);
  if (!rows[0]) throw new NotFoundException(PERSON_NOT_FOUND);
  return rows[0].full_name;
}

const NOT_IN_REGISTRY =
  'No figurás en el padrón como residente de una UF de este barrio. Pedile a la administración que te vincule.';

/**
 * La foto propia de cada vecino, desde el portal. La carga él mismo la primera vez; para cambiarla
 * se la pide a la administración, que ve quién es. Así nadie pone la cara de otro en su ficha.
 */
@Controller('communities/:communityId/faces/mine')
export class OwnFacePhotoController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** La ficha del padrón del usuario, si es residente vigente de alguna UF activa del barrio. */
  private async ownPerson(tx: Tx, userId: string): Promise<string> {
    const id = await this.findOwnPerson(tx, userId);
    if (!id) throw new NotFoundException(NOT_IN_REGISTRY);
    return id;
  }

  private async findOwnPerson(tx: Tx, userId: string): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>(
      `select p.id from persons p
        where p.user_id = $1
          and exists (select 1 from lot_links k join lots l on l.id = k.lot_id
                       where k.person_id = p.id and k.kind = any($2::text[]) and ${linkIsCurrent('k')}
                         and l.retired_at is null)
        order by p.created_at limit 1`,
      [userId, RESIDENT_KINDS],
    );
    return rows[0]?.id ?? null;
  }

  @Get()
  async status(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'faces.upload_own', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const personId = await this.findOwnPerson(tx, user.id);
      if (!personId) {
        return {
          personId: null,
          photo: null,
          canUpload: false,
          hasDocument: false,
          faceTerminals: { loaded: 0, total: 0 },
          message: NOT_IN_REGISTRY,
        };
      }
      const photo = (await tx.query(`${PHOTO_SELECT} where ph.person_id = $1`, [personId])).rows[0] ?? null;
      const { rows } = await tx.query<{ document_number: string | null }>(
        'select document_number from persons where id = $1',
        [personId],
      );
      return {
        personId,
        photo,
        canUpload: photo === null,
        hasDocument: rows[0].document_number !== null,
        faceTerminals: await faceTerminalsOf(tx, personId),
        message: null,
      };
    });
  }

  @Post()
  async upload(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'faces.upload_own', communityId);
    const photo = photoWithConsent(body, true);
    const bytes = parseFacePhoto(photo);
    return this.db.withCommunity(communityId, async (tx) => {
      const personId = await this.ownPerson(tx, user.id);
      await lockPerson(tx, personId);
      const existing = await tx.query('select 1 from person_photos where person_id = $1', [personId]);
      if (existing.rows[0]) {
        throw new ConflictException('Ya tenés una foto cargada. Para cambiarla, pedíselo a la administración.');
      }
      return savePersonPhoto(tx, communityId, user, personId, bytes, true);
    });
  }

  /** El vecino retira su consentimiento cuando quiere: la foto se borra y deja de ir a los faciales. */
  @Delete()
  async remove(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'faces.upload_own', communityId);
    return this.db.withCommunity(communityId, async (tx) =>
      removePersonPhoto(tx, communityId, user, await this.ownPerson(tx, user.id), true, 'No tenés una foto cargada.'),
    );
  }

  @Get('photo')
  @Header('Cache-Control', 'private, no-store')
  async file(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
  ): Promise<StreamableFile> {
    await this.access.assert(user, 'faces.upload_own', communityId);
    const content = await this.db.withCommunity(communityId, async (tx) => {
      const personId = await this.ownPerson(tx, user.id);
      const { rows } = await tx.query<{ content: Buffer }>('select content from person_photos where person_id = $1', [
        personId,
      ]);
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException('Todavía no cargaste tu foto.');
    return new StreamableFile(content, { type: 'image/jpeg', disposition: 'inline; filename="foto.jpg"' });
  }
}
