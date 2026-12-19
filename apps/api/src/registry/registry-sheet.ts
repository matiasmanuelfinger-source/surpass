import { parseCsv } from './csv';
import { normalizeDocumentNumber, normalizePlate } from './normalize';

/**
 * Interpreta la planilla del padrón: una fila por persona vinculada a una UF.
 *
 * Columnas (el orden no importa): UF (obligatoria), manzana, nombre, documento, vínculo,
 * teléfono, email, desde, hasta y patente. No toca la base: devuelve las filas ya normalizadas
 * o la lista completa de errores, cada uno con su número de fila de la planilla.
 */

export type LinkKind = 'owner' | 'cohabitant' | 'tenant' | 'employee' | 'provider';

export interface SheetRow {
  /** Número de fila en la planilla; el encabezado es la fila 1. */
  row: number;
  lotCode: string;
  block: string | null;
  fullName: string | null;
  documentNumber: string | null;
  kind: LinkKind;
  phone: string | null;
  email: string | null;
  validFrom: string | null;
  validUntil: string | null;
  plate: string | null;
}

export interface SheetIssue {
  row: number;
  field: string;
  message: string;
}

export interface ParsedSheet {
  rows: SheetRow[];
  errors: SheetIssue[];
  ignoredColumns: string[];
}

export const MAX_SHEET_ROWS = 5000;

type Column = 'lote' | 'manzana' | 'nombre' | 'documento' | 'vinculo' | 'telefono' | 'email' | 'desde' | 'hasta' | 'patente';

const COLUMN_ALIASES: Record<Column, string[]> = {
  lote: ['lote', 'uf', 'unidad', 'unidad funcional', 'nro lote', 'numero de lote', 'nro uf', 'numero de uf'],
  manzana: ['manzana', 'mza', 'sector'],
  nombre: ['nombre', 'nombre y apellido', 'apellido y nombre', 'nombre completo', 'titular'],
  documento: ['documento', 'dni', 'nro documento', 'numero de documento'],
  vinculo: ['vinculo', 'tipo', 'relacion'],
  telefono: ['telefono', 'celular', 'tel'],
  email: ['email', 'e-mail', 'mail', 'correo', 'correo electronico'],
  desde: ['desde', 'inicio'],
  hasta: ['hasta', 'fin', 'vencimiento', 'fin de alquiler'],
  patente: ['patente', 'dominio'],
};

const KINDS: Record<string, LinkKind> = {
  propietario: 'owner',
  propietaria: 'owner',
  titular: 'owner',
  conviviente: 'cohabitant',
  familiar: 'cohabitant',
  inquilino: 'tenant',
  inquilina: 'tenant',
  empleado: 'employee',
  empleada: 'employee',
  proveedor: 'provider',
  proveedora: 'provider',
};

/** Minúsculas, sin acentos y con espacios simples: así se comparan encabezados y vínculos. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[._]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function columnOf(header: string): Column | null {
  const name = plain(header);
  for (const [column, aliases] of Object.entries(COLUMN_ALIASES) as [Column, string[]][]) {
    if (aliases.includes(name)) return column;
  }
  return null;
}

/** Devuelve la fecha como AAAA-MM-DD, o null si el texto no es una fecha real. */
function parseDate(text: string): string | null {
  let year: number, month: number, day: number;
  let m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (m) {
    [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else {
    m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m) return null;
    [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

export function parseRegistrySheet(text: string): ParsedSheet {
  const records = parseCsv(text);
  const fail = (field: string, message: string): ParsedSheet => ({
    rows: [],
    errors: [{ row: 1, field, message }],
    ignoredColumns: [],
  });
  if (records.length === 0 || records[0].every((cell) => cell.trim() === '')) {
    return fail('planilla', 'La planilla está vacía');
  }

  const columns = new Map<Column, number>();
  const ignoredColumns: string[] = [];
  records[0].forEach((header, index) => {
    if (header.trim() === '') return;
    const column = columnOf(header);
    if (column === null) ignoredColumns.push(header.trim());
    else if (!columns.has(column)) columns.set(column, index);
  });
  if (!columns.has('lote')) return fail('lote', 'Falta la columna «lote»');

  const dataRecords = records
    .slice(1)
    .map((cells, index) => ({ cells, row: index + 2 }))
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ''));
  if (dataRecords.length === 0) return fail('planilla', 'La planilla no tiene filas con datos');
  if (dataRecords.length > MAX_SHEET_ROWS) {
    return fail('planilla', `La planilla supera el máximo de ${MAX_SHEET_ROWS} filas; dividila en partes`);
  }

  const rows: SheetRow[] = [];
  const errors: SheetIssue[] = [];

  for (const { cells, row } of dataRecords) {
    const before = errors.length;
    const error = (field: string, message: string) => errors.push({ row, field, message });
    const cell = (column: Column): string => {
      const index = columns.get(column);
      return index === undefined ? '' : (cells[index] ?? '').trim();
    };
    const limited = (column: Column, max: number): string | null => {
      const value = cell(column);
      if (value.length > max) error(column, `Texto demasiado largo (máximo ${max} caracteres)`);
      return value === '' ? null : value;
    };

    const lotCode = limited('lote', 40);
    if (lotCode === null) error('lote', 'Falta la UF');
    const block = limited('manzana', 40);
    const fullName = limited('nombre', 120);
    const phone = limited('telefono', 40);

    let documentNumber: string | null = null;
    if (cell('documento') !== '') {
      documentNumber = normalizeDocumentNumber(cell('documento'));
      if (!/^[0-9A-Z]{5,15}$/.test(documentNumber)) error('documento', 'Documento inválido');
    }

    let kind: LinkKind = 'owner';
    if (cell('vinculo') !== '') {
      const known = KINDS[plain(cell('vinculo'))];
      if (known) kind = known;
      else error('vinculo', 'Vínculo desconocido: usá propietario, conviviente, inquilino, empleado o proveedor');
    }

    const email = cell('email') === '' ? null : cell('email');
    if (email !== null && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      error('email', 'Correo inválido');
    }

    const date = (column: 'desde' | 'hasta'): string | null => {
      if (cell(column) === '') return null;
      const parsed = parseDate(cell(column));
      if (parsed === null) error(column, 'Fecha inválida: usá DD/MM/AAAA');
      return parsed;
    };
    const validFrom = date('desde');
    const validUntil = date('hasta');
    if (validFrom && validUntil && validFrom > validUntil) {
      error('hasta', 'La fecha de fin no puede ser anterior a la de inicio');
    }
    if (kind === 'tenant' && cell('hasta') === '') {
      error('hasta', 'Un inquilino necesita fecha de fin del alquiler');
    }

    let plate: string | null = null;
    if (cell('patente') !== '') {
      plate = normalizePlate(cell('patente'));
      if (!/^[A-Z0-9]{5,8}$/.test(plate)) error('patente', 'Patente inválida');
    }

    const hasPersonData = documentNumber !== null || phone !== null || email !== null || cell('vinculo') !== '';
    if (fullName === null && hasPersonData) error('nombre', 'Falta el nombre de la persona');

    if (errors.length === before && lotCode !== null) {
      rows.push({ row, lotCode, block, fullName, documentNumber, kind, phone, email, validFrom, validUntil, plate });
    }
  }

  return errors.length > 0 ? { rows: [], errors, ignoredColumns } : { rows, errors, ignoredColumns };
}
