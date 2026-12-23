import { AuthorizationRules, authorizationExpiry, authorizationState } from '../src/authorizations/validity';

/** Instante a partir de una fecha y hora de Argentina. */
const at = (local: string) => new Date(`${local}:00-03:00`);

const single = (date: string, extra: Partial<AuthorizationRules> = {}): AuthorizationRules => ({
  kind: 'single',
  validFrom: date,
  validUntil: date,
  weekdays: null,
  timeFrom: null,
  timeUntil: null,
  maxUses: 1,
  revoked: false,
  ...extra,
});

const range = (from: string, until: string): AuthorizationRules => ({
  ...single(from),
  kind: 'range',
  validUntil: until,
  maxUses: null,
});

const permanent = (extra: Partial<AuthorizationRules> = {}): AuthorizationRules => ({
  kind: 'permanent',
  validFrom: '2027-03-01',
  validUntil: null,
  weekdays: [1, 2, 3, 4, 5],
  timeFrom: '08:00',
  timeUntil: '17:00',
  maxUses: null,
  revoked: false,
  ...extra,
});

describe('vigencia de una invitación de un día', () => {
  const invitation = single('2027-03-10');

  test.each([
    ['el día anterior a las 20:59, fuera del margen', '2027-03-09T20:59', 'upcoming'],
    ['el día anterior a las 21:00, dentro del margen', '2027-03-09T21:00', 'valid'],
    ['el mismo día a la tarde', '2027-03-10T15:00', 'valid'],
    ['pasada la medianoche, dentro del margen', '2027-03-11T02:59', 'valid'],
    ['a las 3 de la mañana siguiente, cuando terminó el margen', '2027-03-11T03:00', 'expired'],
  ])('%s', (_caso, when, expected) => {
    expect(authorizationState(invitation, 0, at(when), 3)).toBe(expected);
  });

  test('sin margen vale exactamente el día, en hora de Argentina', () => {
    expect(authorizationState(invitation, 0, at('2027-03-09T23:59'), 0)).toBe('upcoming');
    expect(authorizationState(invitation, 0, at('2027-03-10T00:00'), 0)).toBe('valid');
    expect(authorizationState(invitation, 0, at('2027-03-10T23:59'), 0)).toBe('valid');
    expect(authorizationState(invitation, 0, at('2027-03-11T00:00'), 0)).toBe('expired');
  });

  test('después del primer ingreso queda usada', () => {
    expect(authorizationState(invitation, 1, at('2027-03-10T15:00'), 3)).toBe('used');
  });

  test('anulada no vale aunque esté en fecha y sin usar', () => {
    expect(authorizationState(single('2027-03-10', { revoked: true }), 0, at('2027-03-10T15:00'), 3)).toBe('revoked');
  });

  test('vence cuando termina el margen del día siguiente', () => {
    expect(authorizationExpiry(invitation, 3)).toEqual(at('2027-03-11T03:00'));
    expect(authorizationExpiry(invitation, 0)).toEqual(at('2027-03-11T00:00'));
  });
});

describe('vigencia de una invitación por rango', () => {
  const invitation = range('2027-03-10', '2027-03-12');

  test('vale todos los días del rango y admite varios ingresos', () => {
    expect(authorizationState(invitation, 0, at('2027-03-10T09:00'), 3)).toBe('valid');
    expect(authorizationState(invitation, 5, at('2027-03-11T22:00'), 3)).toBe('valid');
    expect(authorizationState(invitation, 9, at('2027-03-12T23:59'), 3)).toBe('valid');
  });

  test('antes del primer día todavía no vale y después del último venció', () => {
    expect(authorizationState(invitation, 0, at('2027-03-09T12:00'), 3)).toBe('upcoming');
    expect(authorizationState(invitation, 0, at('2027-03-13T03:00'), 3)).toBe('expired');
    expect(authorizationExpiry(invitation, 3)).toEqual(at('2027-03-13T03:00'));
  });
});

describe('vigencia de una autorización permanente', () => {
  // El 10 de marzo de 2027 es miércoles; el 13, sábado.
  test.each([
    ['un miércoles a media mañana', '2027-03-10T10:00', 'valid'],
    ['un miércoles un minuto antes de su horario', '2027-03-10T07:59', 'out_of_schedule'],
    ['un miércoles justo a la hora de fin', '2027-03-10T17:00', 'valid'],
    ['un miércoles un minuto después de su horario', '2027-03-10T17:01', 'out_of_schedule'],
    ['un sábado, que no es uno de sus días', '2027-03-13T10:00', 'out_of_schedule'],
    ['antes de la fecha desde la que rige', '2027-02-26T10:00', 'upcoming'],
  ])('de lunes a viernes de 8 a 17, %s', (_caso, when, expected) => {
    expect(authorizationState(permanent(), 0, at(when), 3)).toBe(expected);
  });

  test('no se gasta con los ingresos', () => {
    expect(authorizationState(permanent(), 250, at('2027-03-10T10:00'), 3)).toBe('valid');
  });

  test('con fecha de fin vale hasta ese día inclusive, sin margen', () => {
    const untilMarch = permanent({ validUntil: '2027-03-31' });
    expect(authorizationState(untilMarch, 0, at('2027-03-31T16:00'), 3)).toBe('valid');
    expect(authorizationState(untilMarch, 0, at('2027-04-01T10:00'), 3)).toBe('expired');
    expect(authorizationExpiry(untilMarch, 3)).toEqual(at('2027-04-01T00:00'));
  });

  test('sin fecha de fin no vence', () => {
    expect(authorizationExpiry(permanent(), 3)).toBeNull();
  });

  test.each([
    ['el viernes a las 23', '2027-03-12T23:00', 'valid'],
    ['el sábado a las 5, porque el turno empezó el viernes', '2027-03-13T05:00', 'valid'],
    ['el sábado a las 23, que no es uno de sus días', '2027-03-13T23:00', 'out_of_schedule'],
    ['el lunes a las 5, porque el domingo no es uno de sus días', '2027-03-15T05:00', 'out_of_schedule'],
    ['el lunes a las 22', '2027-03-15T22:00', 'valid'],
    ['el miércoles al mediodía', '2027-03-10T12:00', 'out_of_schedule'],
  ])('con horario nocturno de 22 a 6, %s', (_caso, when, expected) => {
    const night = permanent({ timeFrom: '22:00', timeUntil: '06:00' });
    expect(authorizationState(night, 0, at(when), 3)).toBe(expected);
  });

  test('de 0:00 a 23:59 cubre el día entero', () => {
    const allDay = permanent({ timeFrom: '00:00', timeUntil: '23:59' });
    expect(authorizationState(allDay, 0, at('2027-03-10T00:00'), 3)).toBe('valid');
    expect(authorizationState(allDay, 0, new Date('2027-03-10T23:59:59-03:00'), 3)).toBe('valid');
  });
});

describe('vigencia de un delivery o servicio anunciado por horas', () => {
  // Llega el 10/03 entre las 14:00 y las 16:00: vale desde media hora antes hasta media hora después.
  const hourly = single('2027-03-10', { timeFrom: '14:00', timeUntil: '16:00' });

  test.each([
    ['2027-03-10T13:29', 'upcoming'],
    ['2027-03-10T13:30', 'valid'],
    ['2027-03-10T16:29', 'valid'],
    ['2027-03-10T16:30', 'expired'],
  ])('a las %s está %s, sin el margen de 3 horas del día', (when, state) => {
    expect(authorizationState(hourly, 0, at(when), 3)).toBe(state);
  });

  test('una franja que cruza la medianoche termina al día siguiente', () => {
    const night = single('2027-03-10', { timeFrom: '23:00', timeUntil: '01:00' });
    expect(authorizationState(night, 0, at('2027-03-11T00:30'), 3)).toBe('valid');
    expect(authorizationState(night, 0, at('2027-03-11T01:30'), 3)).toBe('expired');
    expect(authorizationExpiry(night, 3)).toEqual(at('2027-03-11T01:30'));
  });

  test('después del ingreso queda usada, como cualquiera de un día', () => {
    expect(authorizationState(hourly, 1, at('2027-03-10T15:00'), 3)).toBe('used');
  });
});
