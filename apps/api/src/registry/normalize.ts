/** Separadores que la gente escribe en documentos y patentes: espacios, puntos y guiones. */
const SEPARATORS = /[\s.\-]/g;

/** DNI o pasaporte sin separadores y en mayúsculas: "30.111.222" -> "30111222". */
export function normalizeDocumentNumber(value: string): string {
  return value.replace(SEPARATORS, '').toUpperCase();
}

/** Patente sin separadores y en mayúsculas: "ab 123 cd" -> "AB123CD". */
export function normalizePlate(value: string): string {
  return value.replace(SEPARATORS, '').toUpperCase();
}
