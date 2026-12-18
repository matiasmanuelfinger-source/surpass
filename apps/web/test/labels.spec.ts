import { approvedByText, can, describeValidity, formatCountdown, weekdaysText } from '../src/lib/labels';

describe('días de una autorización permanente', () => {
  test.each([
    [[1, 2, 3, 4, 5], 'Lunes a viernes'],
    [[1, 2, 3, 4, 5, 6, 7], 'Todos los días'],
    [[1, 3, 5], 'Lunes, miércoles y viernes'],
    [[6, 7], 'Sábado y domingo'],
    [[2], 'Martes'],
    [[5, 1, 3], 'Lunes, miércoles y viernes'],
    [[2, 3, 4], 'Martes a jueves'],
    [[1, 2, 4], 'Lunes, martes y jueves'],
  ])('%j se lee "%s"', (days, expected) => {
    expect(weekdaysText(days)).toBe(expected);
  });
});

describe('vigencia de una autorización en palabras', () => {
  const base = { validUntil: null, weekdays: null, timeFrom: null, timeUntil: null };

  test('una invitación de un día dice el día', () => {
    expect(describeValidity({ ...base, kind: 'single', validFrom: '2026-12-18', validUntil: '2026-12-18' })).toBe('El 18/12/2026');
  });

  test('una invitación por rango dice desde y hasta', () => {
    expect(describeValidity({ ...base, kind: 'range', validFrom: '2026-12-18', validUntil: '2026-12-24' })).toBe(
      'Del 18/12/2026 al 24/12/2026',
    );
  });

  test('una permanente dice días y horario', () => {
    const permanent = { ...base, kind: 'permanent' as const, validFrom: '2026-12-18', weekdays: [1, 2, 3, 4, 5], timeFrom: '08:00', timeUntil: '17:00' };
    expect(describeValidity(permanent)).toBe('Lunes a viernes, de 08:00 a 17:00');
    expect(describeValidity({ ...permanent, validUntil: '2027-03-31' })).toBe('Lunes a viernes, de 08:00 a 17:00, hasta el 31/03/2027');
  });

  test('una permanente de día completo no muestra un horario', () => {
    const allDay = { ...base, kind: 'permanent' as const, validFrom: '2026-12-18', weekdays: [6, 7], timeFrom: '00:00', timeUntil: '23:59' };
    expect(describeValidity(allDay)).toBe('Sábado y domingo, a cualquier hora');
  });
});

describe('cuenta regresiva de una consulta al lote', () => {
  test.each([
    [75, '1:15'],
    [60, '1:00'],
    [9, '0:09'],
    [0, '0:00'],
    [-4, '0:00'],
    [600, '10:00'],
  ])('%i segundos se leen %s', (seconds, expected) => {
    expect(formatCountdown(seconds)).toBe(expected);
  });
});

describe('quién autorizó una visita y por dónde', () => {
  test('una respuesta del portal lo dice', () => {
    expect(approvedByText('Olga Titular', 'portal')).toBe('Autorizó Olga Titular desde el portal');
  });

  test('una respuesta por teléfono lo dice', () => {
    expect(approvedByText('Olga Titular', 'phone')).toBe('Autorizó Olga Titular por teléfono');
  });

  test('sin el dato del canal dice solo quién', () => {
    expect(approvedByText('Olga Titular', null)).toBe('Autorizó Olga Titular');
  });
});

describe('qué ve un vecino en el panel', () => {
  test('quien puede responder consultas de la guardia recibe los avisos', () => {
    expect(can.respondConsultations(['guard_queries.respond', 'invitations.create'])).toBe(true);
    expect(can.respondConsultations(['movements.register'])).toBe(false);
  });
});
