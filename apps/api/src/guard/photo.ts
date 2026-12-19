import { BadRequestException } from '@nestjs/common';

/** Tope de la foto ya comprimida por el panel. La base de datos repite este límite. */
export const MAX_PHOTO_BYTES = 400_000;

const DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Convierte la foto que manda el panel (JPEG como data URL) en bytes para guardar.
 * Solo se acepta JPEG y se revisa el contenido, no solo lo que dice el encabezado: esos bytes
 * después se sirven como imagen a otros usuarios.
 */
export function parsePhoto(dataUrl: string): Buffer {
  return parsePhotoUpTo(dataUrl, MAX_PHOTO_BYTES);
}

/** Lo mismo, con otro tope: el de los terminales faciales es más bajo. */
export function parsePhotoUpTo(dataUrl: string, maxBytes: number): Buffer {
  const match = DATA_URL.exec(dataUrl);
  const bytes = match ? Buffer.from(match[1], 'base64') : null;
  const isJpeg =
    bytes !== null &&
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9;
  if (!isJpeg) throw new BadRequestException('La foto tiene que ser una imagen JPEG.');
  if (bytes.length > maxBytes) throw new BadRequestException('La foto es demasiado pesada. Probá sacarla de nuevo.');
  return bytes;
}
