import { describeValidity, weekdaysText } from '../src/lib/labels';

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
