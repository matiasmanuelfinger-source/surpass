import { z } from 'zod';
import { normalizeDocumentNumber, normalizePlate } from '../registry/normalize';

/** Texto opcional: recorta espacios y trata el texto vacío como ausente. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullish()
    .transform((v) => v ?? null);

/** DNI o pasaporte, sin puntos ni espacios. */
export const documentNumber = z
  .string()
  .transform(normalizeDocumentNumber)
  .refine((v) => /^[0-9A-Z]{5,15}$/.test(v), 'Documento inválido');

/** Patente, sin espacios ni guiones. */
export const plate = z
  .string()
  .transform(normalizePlate)
  .refine((v) => /^[A-Z0-9]{5,8}$/.test(v), 'Patente inválida');

/** Deja pasar null, undefined o texto vacío como null antes de validar el dato. */
export const blankAsNull = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullish()).transform((v) => v ?? null);
