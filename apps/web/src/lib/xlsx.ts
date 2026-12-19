/**
 * Lectura de planillas de Excel (.xlsx) en el navegador, sin librerías: un .xlsx es un ZIP con
 * XML adentro. Se lee la primera hoja y se pasa a CSV con `;`, que es lo que la API ya recibe para
 * el padrón. Las reglas de la planilla siguen viviendo en la API.
 */

export const XLSX_UNREADABLE =
  'No se pudo leer la planilla de Excel. Guardala como «Libro de Excel (.xlsx)» o como «CSV UTF-8» y elegila de nuevo.';
const TOO_BIG = 'La planilla es demasiado grande para leerla. Dejá solo la hoja del padrón o guardala como CSV.';

/** Lo que pueden ocupar, ya descomprimidos, los archivos que se leen de la planilla. */
const MAX_BYTES = 20 * 1024 * 1024;

interface ZipEntry {
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

/** El índice del ZIP: dónde está cada archivo y cuánto ocupa. */
function zipIndex(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error(XLSX_UNREADABLE);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const names = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new Error(XLSX_UNREADABLE);
    const nameLength = view.getUint16(at + 28, true);
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, {
      method: view.getUint16(at + 10, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

class XlsxFile {
  private readonly entries: Map<string, ZipEntry>;
  private budget: number;

  constructor(
    private readonly bytes: Uint8Array,
    maxBytes: number,
  ) {
    this.entries = zipIndex(bytes);
    this.budget = maxBytes;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** El texto de un archivo de adentro, descomprimido sin pasar del tope. */
  async text(name: string): Promise<string> {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(XLSX_UNREADABLE);
    if (entry.size > this.budget) throw new Error(TOO_BIG);
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    if (view.getUint32(entry.offset, true) !== 0x04034b50) throw new Error(XLSX_UNREADABLE);
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const raw = this.bytes.subarray(start, start + entry.compressedSize);
    let data: Uint8Array;
    if (entry.method === 0) data = raw;
    else if (entry.method === 8) data = await this.inflate(raw);
    else throw new Error(XLSX_UNREADABLE);
    this.budget -= data.length;
    return new TextDecoder('utf-8').decode(data);
  }

  /** Descomprime cortando apenas se pasa del tope: el tamaño que declara el ZIP puede mentir. */
  private async inflate(raw: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > this.budget) {
          await reader.cancel();
          throw new Error(TOO_BIG);
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof Error && err.message === TOO_BIG) throw err;
      throw new Error(XLSX_UNREADABLE);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()];
    const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return String.fromCodePoint(n);
  });
}

/** Valor de un atributo dentro de una etiqueta de apertura. */
function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? decodeXml(match[1]) : null;
}

/** El texto de un `<si>` o un `<is>`: todos sus `<t>`, también los de texto con formato. */
function runsText(xml: string): string {
  let out = '';
  for (const match of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += decodeXml(match[1]);
  return out;
}

/** Formatos de número de Excel que son fechas: los de fábrica y los propios con día, mes o año. */
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
function dateStyles(stylesXml: string | null): Set<number> {
  const dates = new Set<number>();
  if (!stylesXml) return dates;
  const custom = new Map<number, string>();
  for (const match of stylesXml.matchAll(/<numFmt\s[^>]*>/g)) {
    const id = Number(attr(match[0], 'numFmtId'));
    custom.set(id, attr(match[0], 'formatCode') ?? '');
  }
  const isDate = (id: number) => {
    if (custom.has(id)) {
      const code = custom.get(id)!.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
      return /[dy]/i.test(code) || /m/i.test(code.replace(/[hs]+:?m+|m+:?s+/gi, ''));
    }
    return BUILT_IN_DATES.has(id);
  };
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
  let index = 0;
  for (const match of xfs.matchAll(/<xf\s[^>]*>/g)) {
    if (isDate(Number(attr(match[0], 'numFmtId') ?? 0))) dates.add(index);
    index += 1;
  }
  return dates;
}

/** Día de Excel (desde el 30/12/1899) como dd/mm/aaaa, que es como la API lee las fechas. */
function excelDate(serial: number): string {
  const at = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(at.getUTCDate())}/${two(at.getUTCMonth() + 1)}/${at.getUTCFullYear()}`;
}

/** Un número como lo escribiría una persona: 30123456 y no 3.0123456E7. */
function plainNumber(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  if (Number.isInteger(n)) return BigInt(Math.round(n)).toString();
  return String(Number(n.toPrecision(15)));
}

/** Número de columna (desde 0) de una referencia como "C12". */
function columnOf(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

function csvField(value: string): string {
  return /[";\r\n]/.test(value) || /^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** La primera hoja del libro, según el orden de las pestañas. */
async function firstSheetPath(file: XlsxFile): Promise<string> {
  const workbook = await file.text('xl/workbook.xml');
  const sheet = /<sheet\s[^>]*>/.exec(workbook)?.[0];
  const relId = sheet && (attr(sheet, 'r:id') ?? /\s[\w]+:id="([^"]*)"/.exec(sheet)?.[1] ?? null);
  if (relId && file.has('xl/_rels/workbook.xml.rels')) {
    const rels = await file.text('xl/_rels/workbook.xml.rels');
    for (const match of rels.matchAll(/<Relationship\s[^>]*>/g)) {
      if (attr(match[0], 'Id') !== relId) continue;
      const target = attr(match[0], 'Target') ?? '';
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
      if (file.has(path)) return path;
    }
  }
  if (file.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  throw new Error(XLSX_UNREADABLE);
}

/** Pasa la primera hoja de un .xlsx a CSV con `;` y renglones con CRLF, sin las filas vacías del final. */
export async function xlsxToCsv(buffer: ArrayBuffer, options: { maxBytes?: number } = {}): Promise<string> {
  const file = new XlsxFile(new Uint8Array(buffer), options.maxBytes ?? MAX_BYTES);
  const sheetXml = await file.text(await firstSheetPath(file));
  const shared = file.has('xl/sharedStrings.xml')
    ? [...(await file.text('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runsText(m[1]))
    : [];
  const dates = dateStyles(file.has('xl/styles.xml') ? await file.text('xl/styles.xml') : null);

  const rows: string[][] = [];
  for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number(attr(`<row${rowMatch[1]}>`, 'r') ?? rows.length + 1);
    const cells: string[] = [];
    let next = 0;
    for (const cellMatch of (rowMatch[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const open = `<c${cellMatch[1]}>`;
      const ref = attr(open, 'r');
      const column = ref ? columnOf(ref) : next;
      next = column + 1;
      const body = cellMatch[2] ?? '';
      const type = attr(open, 't') ?? 'n';
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = '';
      if (type === 's') value = shared[Number(raw)] ?? '';
      else if (type === 'inlineStr') value = runsText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (type === 'str' || type === 'e') value = decodeXml(raw ?? '');
      else if (type === 'b') value = raw === '1' ? 'VERDADERO' : 'FALSO';
      else if (raw !== undefined) {
        value = dates.has(Number(attr(open, 's') ?? 0)) ? excelDate(Number(raw)) : plainNumber(raw);
      }
      cells[column] = value;
    }
    rows[rowNumber - 1] = Array.from(cells, (cell) => cell ?? '');
  }

  const filled = Array.from(rows, (row) => row ?? []);
  while (filled.length > 0 && filled[filled.length - 1].every((cell) => cell.trim() === '')) filled.pop();
  const width = Math.max(0, ...filled.map((row) => row.length));
  return filled.map((row) => Array.from({ length: width }, (_, i) => csvField(row[i] ?? '')).join(';')).join('\r\n');
}
