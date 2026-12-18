import { normalizeDocumentNumber } from '../registry/normalize';

export interface DniScan {
  fullName: string;
  documentNumber: string;
  /** AAAA-MM-DD, o null si la lectura no trae una fecha válida. */
  birthDate: string | null;
}

/**
 * Posición de cada dato según el formato del código de barras (PDF417) del DNI argentino.
 * El DNI tarjeta trae 8 o 9 campos; el formato anterior, 16 o 17 y empieza con el separador.
 */
const LAYOUTS: { parts: number[]; surname: number; names: number; document: number; birth: number }[] = [
  { parts: [8, 9], surname: 1, names: 2, document: 4, birth: 6 },
  { parts: [16, 17], surname: 4, names: 5, document: 1, birth: 7 },
];

const titleCase = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');

function parseDate(text: string): string | null {
  const match = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(text.trim());
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const valid = date.getUTCDate() === Number(day) && date.getUTCMonth() === Number(month) - 1;
  return valid ? `${year}-${month}-${day}` : null;
}

/**
 * Interpreta lo que escribe un lector de código de barras al pasar un DNI.
 * Devuelve null si el texto no es la lectura de un DNI (un nombre, una patente, un número suelto).
 *
 * Los lectores que funcionan como teclado mandan teclas, no letras: con Windows en español la
 * arroba llega como comillas y la barra de las fechas como guion. Se aceptan las dos formas.
 */
export function parseDniScan(text: string): DniScan | null {
  const raw = text.trim();
  const separator = raw.includes('@') ? '@' : '"';
  const parts = raw.split(separator);
  const layout = LAYOUTS.find((l) => l.parts.includes(parts.length));
  if (!layout) return null;

  const documentNumber = normalizeDocumentNumber(parts[layout.document]);
  if (!/^[0-9]{6,9}$/.test(documentNumber)) return null;
  const fullName = titleCase(`${parts[layout.names]} ${parts[layout.surname]}`);
  if (fullName === '') return null;

  return { fullName, documentNumber, birthDate: parseDate(parts[layout.birth]) };
}
