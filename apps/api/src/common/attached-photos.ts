import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { Tx } from '../db/database';
import { parsePhoto } from '../guard/photo';

/** Fotos que se adjuntan a un pedido, a un acta, a un descargo, a un mensaje de un pedido o a un paquete. La base repite el tope. */
export const MAX_ATTACHED_PHOTOS = 3;

/** Dónde se guardan las fotos de cada cosa. Nombres fijos: nunca salen de lo que manda el usuario. */
const TABLES = {
  request: { table: 'request_photos', column: 'request_id' },
  update: { table: 'request_update_photos', column: 'update_id' },
  infraction: { table: 'infraction_photos', column: 'infraction_id' },
  // El descargo es uno por acta: sus fotos van por el acta.
  appeal: { table: 'infraction_appeal_photos', column: 'infraction_id' },
  parcel: { table: 'parcel_photos', column: 'parcel_id' },
} as const;
export type PhotoOwner = keyof typeof TABLES;

/** El campo `photos` del pedido: hasta 3 JPEG como data URL. `noun` es "pedido" o "acta". */
export const photosField = (noun: string) =>
  z
    .array(z.string().max(600_000))
    .max(MAX_ATTACHED_PHOTOS, `Hasta ${MAX_ATTACHED_PHOTOS} fotos por ${noun}`)
    .default([]);

/** Revisa cada foto antes de tocar la base: una mala frena todo el pedido. */
export const parsePhotos = (photos: string[]): Buffer[] => photos.map(parsePhoto);

export async function insertPhotos(tx: Tx, owner: PhotoOwner, communityId: string, ownerId: string, photos: Buffer[]) {
  const { table, column } = TABLES[owner];
  for (const [index, content] of photos.entries()) {
    await tx.query(`insert into ${table} (community_id, ${column}, position, content) values ($1, $2, $3, $4)`, [
      communityId,
      ownerId,
      index + 1,
      content,
    ]);
  }
}

/** Cuántas fotos tiene, para el select: `${photoCount('request', 'r')} as photos`. */
export const photoCount = (owner: PhotoOwner, alias: string) =>
  `(select count(*)::int from ${TABLES[owner].table} ph where ph.${TABLES[owner].column} = ${alias}.id)`;

export function checkPosition(position: number, noun: string) {
  if (position < 1 || position > MAX_ATTACHED_PHOTOS) {
    throw new BadRequestException(`Hasta ${MAX_ATTACHED_PHOTOS} fotos por ${noun}`);
  }
}

export async function photoAt(tx: Tx, owner: PhotoOwner, ownerId: string, position: number): Promise<Buffer | null> {
  const { table, column } = TABLES[owner];
  const { rows } = await tx.query<{ content: Buffer }>(
    `select content from ${table} where ${column} = $1 and position = $2`,
    [ownerId, position],
  );
  return rows[0]?.content ?? null;
}
