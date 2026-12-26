import { messageOf } from '../src/lib/client';

describe('mensajes de error del panel', () => {
  test('un error de validación dice solo los mensajes, sin el nombre técnico del campo', () => {
    const body = {
      message: 'Datos inválidos',
      errors: [
        { field: 'lateInterestPercent', message: 'Por día, el interés puede ser hasta 1 %.' },
        { field: 'total', message: 'Cargá el total del mes.' },
      ],
    };
    expect(messageOf(400, body)).toBe('Por día, el interés puede ser hasta 1 %. Cargá el total del mes.');
  });

  test('a un mensaje sin punto final se lo suma', () => {
    expect(messageOf(400, { message: 'Datos inválidos', errors: [{ field: 'x', message: 'Escribí el nombre' }] })).toBe(
      'Escribí el nombre.',
    );
  });

  test('sin errores por campo, el mensaje de la API; sin mensaje, uno por el código', () => {
    expect(messageOf(409, { message: 'Ese mes ya está liquidado.' })).toBe('Ese mes ya está liquidado.');
    expect(messageOf(403, {})).toBe('No tenés permiso para hacer esto.');
  });
});
