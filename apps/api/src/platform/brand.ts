import { BadRequestException } from '@nestjs/common';

/** Tope del logo ya convertido a PNG por el panel. La base de datos repite este límite. */
export const MAX_LOGO_BYTES = 300_000;
export const MIN_LOGO_SIDE = 64;
export const MAX_LOGO_SIDE = 2000;

/** Direcciones que no puede tomar un barrio: son pantallas del panel o podrían confundir. */
export const RESERVED_SLUGS = new Set([
  'admin',
  'administracion',
  'api',
  'activar',
  'auditoria',
  'barrios',
  'cambiar-clave',
  'doble-factor',
  'facturacion',
  'ingresar',
  'mi-cuenta',
  'soporte',
  'surpass',
]);

/** Texto claro que va encima del color principal en el panel y en el ingreso del barrio. */
const LIGHT_TEXT = '#c8c8c8';

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contraste entre dos colores según WCAG: de 1 (iguales) a 21 (negro y blanco). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Por qué no sirven los colores elegidos, o null si se leen bien. */
export function colorProblem(color: string | null, accent: string | null): string | null {
  if (color === null) return accent === null ? null : 'Elegí primero el color principal y después el de acento.';
  if (contrast(color, LIGHT_TEXT) < 4.5)
    return 'Elegí un color principal más oscuro: el texto del menú y del ingreso va en claro encima y así no se lee.';
  if (accent !== null && contrast(color, accent) < 3)
    return 'El color de acento se parece demasiado al principal: elegí uno que se distinga, más claro o más vivo.';
  return null;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Convierte el logo que manda el panel (PNG como data URL) en bytes para guardar, y dice su
 * tamaño. Se revisa el contenido, no solo el encabezado: esos bytes se sirven a otros, también sin
 * sesión en el ingreso del barrio. SVG no: puede llevar código.
 */
export function parseLogo(dataUrl: string): { bytes: Buffer; width: number; height: number } {
  const match = DATA_URL.exec(dataUrl);
  const bytes = match ? Buffer.from(match[1], 'base64') : null;
  const isPng =
    bytes !== null &&
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
    bytes.toString('ascii', 12, 16) === 'IHDR';
  if (!isPng) throw new BadRequestException('El logo tiene que ser una imagen PNG.');
  if (bytes.length > MAX_LOGO_BYTES) throw new BadRequestException('El logo pesa más de 300 KB. Probá con uno más liviano.');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (Math.min(width, height) < MIN_LOGO_SIDE)
    throw new BadRequestException(`El logo es muy chico: tiene que medir al menos ${MIN_LOGO_SIDE} px de cada lado.`);
  if (Math.max(width, height) > MAX_LOGO_SIDE)
    throw new BadRequestException(`El logo es muy grande: tiene que medir a lo sumo ${MAX_LOGO_SIDE} px de lado.`);
  return { bytes, width, height };
}
