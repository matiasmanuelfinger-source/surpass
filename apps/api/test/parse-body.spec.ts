import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../src/common/http';

describe('validación de entradas', () => {
  const schema = z.object({ email: z.string().min(1), wait: z.number().int(), photos: z.array(z.string()).max(8).default([]) }).strict();

  const errorsOf = (body: unknown): { field: string; message: string }[] => {
    try {
      parseBody(schema, body);
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      return ((err as BadRequestException).getResponse() as { errors: { field: string; message: string }[] }).errors;
    }
    throw new Error('Se esperaba un rechazo');
  };

  test('devuelve los datos cuando cumplen', () => {
    expect(parseBody(schema, { email: 'a@example.com', wait: 60 })).toEqual({ email: 'a@example.com', wait: 60, photos: [] });
  });

  test('un campo que falta, de otro tipo o de más se explica en castellano', () => {
    const errors = errorsOf({ wait: 'sesenta', extra: true });
    expect(errors.map((e) => e.field).sort()).toEqual(['', 'email', 'wait']);
    for (const { message } of errors) {
      expect(message).not.toMatch(/invalid|expected|received|required|unrecognized/i);
      expect(message).toMatch(/inválida|desconocida/);
    }
  });

  test('una lista enorme de datos inválidos se rechaza sin juntar un error por elemento', () => {
    const errors = errorsOf({ email: 'a@example.com', wait: 60, photos: Array.from({ length: 200_000 }, () => 1) });
    expect(errors.length).toBeLessThan(10);
    expect(errors.every((e) => e.field.startsWith('photos'))).toBe(true);
  });
});
