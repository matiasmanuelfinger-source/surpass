import { ruleSql } from '../platform/access-rules';
import { PushService } from '../push/push.service';
import { residentUsers } from '../push/recipients';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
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
import { checkPosition, insertPhotos, parsePhotos, photoAt, photoCount, photosField } from '../common/attached-photos';
import { optionalText } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent, orderByKind, requireActiveLot, requireLot, requireOpenShift } from '../guard/guard-data';
import { parsePhotoUpTo } from '../guard/photo';

const receiveSchema = z
  .object({
    lotId: z.string().uuid(),
    recipientName: z.string().trim().min(1, 'Escribí para quién es el paquete.').max(120),
    carrier: optionalText(80),
    description: optionalText(200),
    pieces: z.number().int().min(1).max(20).default(1),
    photos: photosField('paquete'),
  })
  .strict();

const pickupSchema = z
  .object({
    name: z.string().trim().max(120).default('').refine((v) => v !== '', 'Escribí quién lo va a retirar.'),
    document: optionalText(20),
  })
  .strict();

/** Texto que tiene que venir escrito, con el mensaje que ve el guardia si falta. */
const required = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max)
    .default('')
    .refine((v) => v !== '', message);

const handOffSchema = z.discriminatedUnion('outcome', [
  z
    .object({
      outcome: z.literal('picked_up'),
      pickedUpBy: required(120, 'Escribí quién lo retira.'),
      // La firma de quien lo retira, dibujada en la pantalla del puesto: JPEG como data URL.
      signature: z.string().max(150_000).optional(),
    })
    .strict(),
  z.object({ outcome: z.enum(['returned', 'mistake']), note: required(300, 'Escribí el motivo.') }).strict(),
]);

const listSchema = z.object({ state: z.enum(['waiting', 'all']).default('waiting') }).strict();

/** Cuánto tiempo ve el vecino lo que ya salió de la guardia: los días que eligió el barrio. */
const RESIDENT_HISTORY = `make_interval(days => ${ruleSql('parcelHistoryDays', 'p.community_id')})`;

const PARCEL_SELECT = `
  select p.id, p.lot_id as "lotId", l.code as "lotCode", p.recipient_name as "recipientName", p.carrier,
         p.description, p.pieces, p.received_at as "receivedAt", p.received_by_name as "receivedByName",
         gp.name as "guardPostName",
         coalesce(h.outcome, 'waiting') as state, h.handed_at as "handedAt", h.picked_up_by as "pickedUpBy",
         h.note as "handNote", h.handed_by_name as "handedByName",
         ${photoCount('parcel', 'p')} as photos,
         exists (select 1 from parcel_handoff_signatures sg where sg.parcel_id = p.id) as signed,
         (select json_build_object('name', a.name, 'document', a.document, 'authorizedByName', a.authorized_by_name)
            from parcel_pickup_authorizations a where a.parcel_id = p.id
           order by a.created_at desc, a.id desc limit 1) as "pickupBy"
    from parcels p
    join lots l on l.id = p.lot_id
    join shifts s on s.id = p.shift_id
    join guard_posts gp on gp.id = s.guard_post_id
    left join parcel_handoffs h on h.parcel_id = p.id`;

interface ParcelView {
  id: string;
  lotId: string;
  state: string;
  receivedByName?: string;
  handedByName?: string | null;
  [key: string]: unknown;
}

interface Contact {
  fullName: string;
  phone: string;
}

/** Residentes vigentes de la UF con teléfono, para avisarles desde el WhatsApp del puesto. */
async function contactsOf(tx: Tx, lotId: string): Promise<Contact[]> {
  const { rows } = await tx.query<Contact>(
    `select p.full_name as "fullName", p.phone
       from lot_links k join persons p on p.id = k.person_id
      where k.lot_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')}
        and nullif(trim(p.phone), '') is not null
      order by ${orderByKind('k')}, k.created_at, p.full_name`,
    [lotId, RESIDENT_KINDS],
  );
  return rows;
}

async function withContacts(tx: Tx, parcels: ParcelView[]) {
  const byLot = new Map<string, Contact[]>();
  for (const p of parcels) if (!byLot.has(p.lotId)) byLot.set(p.lotId, await contactsOf(tx, p.lotId));
  return parcels.map((p) => ({ ...p, contacts: byLot.get(p.lotId) ?? [] }));
}

/**
 * Paquetería: la guardia recibe los paquetes de las UF, avisa al vecino y registra cómo sale cada
 * uno (lo retiran, se devuelve o se anula por error). El vecino ve los suyos desde el portal.
 */
@Controller('communities/:communityId/parcels')
export class ParcelsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly push: PushService,
  ) {}

  @Post()
  @HttpCode(201)
  async receive(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'parcels.receive', communityId);
    const input = parseBody(receiveSchema, body);
    const photos = parsePhotos(input.photos);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      await requireActiveLot(tx, input.lotId);
      const { rows } = await tx.query<{ id: string }>(
        `insert into parcels (community_id, lot_id, recipient_name, carrier, description, pieces, shift_id, received_by, received_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [
          communityId,
          input.lotId,
          input.recipientName,
          input.carrier,
          input.description,
          input.pieces,
          shift.id,
          user.id,
          user.fullName,
        ],
      );
      await insertPhotos(tx, 'parcel', communityId, rows[0].id, photos);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'parcel.receive',
        entity: 'parcel',
        entityId: rows[0].id,
        detail: { parcelId: rows[0].id, lotId: input.lotId, pieces: input.pieces, photos: photos.length },
      });
      const from = input.carrier ? ` de ${input.carrier}` : '';
      this.push.notifyAfter(tx, await residentUsers(tx, communityId, [input.lotId]), {
        title: 'Llegó un paquete',
        body: `${input.pieces > 1 ? `${input.pieces} bultos` : 'Un paquete'}${from} para ${input.recipientName}. Retiralo en la guardia.`,
        url: `/b/${communityId}/mis-paquetes`,
        tag: `paquete-${rows[0].id}`,
        topic: 'parcels',
      });
      const [parcel] = await withContacts(tx, [await parcelById(tx, rows[0].id)]);
      return parcel;
    });
  }

  /** Lo que espera en la guardia (el más viejo primero) o el historial completo (lo último primero). */
  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Query() query: unknown) {
    await this.access.assertAny(user, ['parcels.receive', 'parcels.view_all'], communityId);
    const { state } = parseBody(listSchema, query);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<ParcelView>(
        state === 'waiting'
          ? `${PARCEL_SELECT} where h.id is null order by p.received_at, p.id`
          : `${PARCEL_SELECT} order by p.received_at desc, p.id limit 200`,
      );
      return withContacts(tx, rows);
    });
  }

  /** Los paquetes de sus UF: lo que espera en la guardia y lo que salió en los últimos días que eligió el barrio. */
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'parcels.view_own_lot', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<ParcelView>(
        `${PARCEL_SELECT}
          where p.lot_id in (select k.lot_id from persons r join lot_links k on k.person_id = r.id
                              where r.user_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')})
            and (h.id is null or h.handed_at > now() - ${RESIDENT_HISTORY})
          order by (h.id is null) desc, p.received_at desc, p.id
          limit 50`,
        [user.id, RESIDENT_KINDS],
      );
      // El vecino no necesita saber qué guardia lo recibió o lo entregó.
      return rows.map(({ receivedByName: _r, handedByName: _h, ...rest }) => rest);
    });
  }

  /** Una foto del paquete: la ve la guardia, quien ve todos y los residentes vigentes de la UF. */
  @Get(':parcelId/photos/:position')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Param('position', ParseIntPipe) position: number,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(
      user,
      ['parcels.receive', 'parcels.view_all', 'parcels.view_own_lot'],
      communityId,
    );
    checkPosition(position, 'paquete');
    const content = await this.db.withCommunity(communityId, async (tx) => {
      if (granted.has('parcels.receive') || granted.has('parcels.view_all')) {
        const found = await tx.query('select id from parcels where id = $1', [parcelId]);
        if (!found.rows[0]) return null;
      } else {
        await requireOwnParcel(tx, user.id, parcelId);
      }
      return photoAt(tx, 'parcel', parcelId, position);
    });
    if (!content) throw new NotFoundException('Ese paquete no tiene esa foto.');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  /** La firma de quien lo retiró: la ven los mismos que ven las fotos del paquete. */
  @Get(':parcelId/signature')
  @Header('Cache-Control', 'private, no-store')
  async signature(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
  ): Promise<StreamableFile> {
    const granted = await this.access.assertAny(
      user,
      ['parcels.receive', 'parcels.view_all', 'parcels.view_own_lot'],
      communityId,
    );
    const content = await this.db.withCommunity(communityId, async (tx) => {
      if (!granted.has('parcels.receive') && !granted.has('parcels.view_all')) {
        await requireOwnParcel(tx, user.id, parcelId);
      }
      const { rows } = await tx.query<{ content: Buffer }>(
        'select content from parcel_handoff_signatures where parcel_id = $1',
        [parcelId],
      );
      return rows[0]?.content ?? null;
    });
    if (!content) throw new NotFoundException('Ese paquete no tiene firma.');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  /**
   * Un residente vigente de la UF dice quién va a retirar el paquete. Vale la última: una nueva
   * reemplaza a la anterior. Solo mientras el paquete espera en la guardia.
   */
  @Post(':parcelId/pickup-authorizations')
  @HttpCode(201)
  async authorizePickup(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'parcels.view_own_lot', communityId);
    const input = parseBody(pickupSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireOwnParcel(tx, user.id, parcelId);
      const out = await tx.query('select id from parcel_handoffs where parcel_id = $1', [parcelId]);
      if (out.rows[0]) throw new ConflictException('Ese paquete ya salió de la guardia.');
      await tx.query(
        `insert into parcel_pickup_authorizations (community_id, parcel_id, name, document, authorized_by, authorized_by_name)
         values ($1, $2, $3, $4, $5, (select coalesce((select full_name from persons where user_id = $5 and merged_into is null limit 1), $6)))`,
        [communityId, parcelId, input.name, input.document, user.id, user.fullName],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'parcel.authorize_pickup',
        entity: 'parcel',
        entityId: parcelId,
        detail: { parcelId },
      });
      const { receivedByName: _r, handedByName: _h, ...rest } = await parcelById(tx, parcelId);
      return rest;
    });
  }

  @Post(':parcelId/hand-off')
  @HttpCode(201)
  async handOff(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'parcels.receive', communityId);
    const input = parseBody(handOffSchema, body);
    const signature = input.outcome === 'picked_up' && input.signature ? parseSignature(input.signature) : null;
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query('select id from parcels where id = $1', [parcelId]);
      if (!found.rows[0]) throw new NotFoundException('El paquete no existe en este barrio.');
      const shift = await requireOpenShift(tx, user.id);
      const pickedUpBy = input.outcome === 'picked_up' ? input.pickedUpBy : null;
      const note = input.outcome === 'picked_up' ? null : input.note;
      const inserted = await tx.query(
        `insert into parcel_handoffs (community_id, parcel_id, outcome, picked_up_by, note, shift_id, handed_by, handed_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (parcel_id) do nothing returning id`,
        [communityId, parcelId, input.outcome, pickedUpBy, note, shift.id, user.id, user.fullName],
      );
      if (!inserted.rows[0]) throw new ConflictException('Ese paquete ya salió de la guardia.');
      if (signature) {
        await tx.query('insert into parcel_handoff_signatures (community_id, parcel_id, content) values ($1, $2, $3)', [
          communityId,
          parcelId,
          signature,
        ]);
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'parcel.hand_off',
        entity: 'parcel',
        entityId: parcelId,
        detail: { parcelId, outcome: input.outcome, signed: signature !== null },
      });
      return parcelById(tx, parcelId);
    });
  }
}

/** Tope de la firma: es un trazo sobre fondo blanco, pesa poco. La base repite el límite. */
const MAX_SIGNATURE_BYTES = 100_000;

function parseSignature(dataUrl: string): Buffer {
  try {
    return parsePhotoUpTo(dataUrl, MAX_SIGNATURE_BYTES);
  } catch {
    throw new BadRequestException('La firma tiene que ser una imagen JPEG.');
  }
}

/** El paquete es de una UF donde la persona es residente vigente; si no, no existe para ella. */
async function requireOwnParcel(tx: Tx, userId: string, parcelId: string) {
  const { rows } = await tx.query(
    `select 1 from parcels p
      where p.id = $1
        and p.lot_id in (select k.lot_id from persons r join lot_links k on k.person_id = r.id
                          where r.user_id = $2 and k.kind = any($3::text[]) and ${linkIsCurrent('k')})`,
    [parcelId, userId, RESIDENT_KINDS],
  );
  if (!rows[0]) throw new NotFoundException('El paquete no existe en este barrio.');
}

async function parcelById(tx: Tx, id: string): Promise<ParcelView> {
  const { rows } = await tx.query<ParcelView>(`${PARCEL_SELECT} where p.id = $1`, [id]);
  return rows[0];
}
