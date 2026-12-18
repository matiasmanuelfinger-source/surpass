/** Planilla para descargar: separada por punto y coma, como la abre Excel en la Argentina. */
const SEPARATOR = ';';
/** Marca de UTF-8: sin ella Excel muestra mal los acentos. */
const BOM = '\uFEFF';

/**
 * Una celda. Lo que empieza como fórmula (=, +, -, @, tabulación o retorno) se escribe con un
 * apóstrofo adelante, para que la planilla lo muestre como texto y no lo ejecute: en el reporte
 * hay texto que escribió gente de afuera, como el nombre que dio una visita.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): Buffer {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(SEPARATOR));
  return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
}
