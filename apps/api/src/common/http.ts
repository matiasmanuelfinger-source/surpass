import { BadRequestException } from '@nestjs/common';
import { ZodTypeAny, z } from 'zod';

// Lo que zod explica por su cuenta (un campo que falta, un tipo que no es) sale en castellano.
z.config(z.locales.es());

/** Valida el cuerpo de un pedido; si no cumple, responde 400 con el detalle por campo. */
export function parseBody<S extends ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      message: 'Datos inválidos',
      errors: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}

/** Código de error de PostgreSQL, si el error viene de la base. */
export function pgErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';
