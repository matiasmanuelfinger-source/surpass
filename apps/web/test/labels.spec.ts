import type { Authorization } from '../src/lib/types';
import {
  byWhenItApplies,
  parseMoney,
  parseDecimal,
  LEDGER_KIND_LABEL,
  formatShare,
  invoiceSummary,
  INVOICE_STATUS_LABEL,
  MANUAL_PAYMENT_METHODS,
  onlinePaymentText,
  balanceText,
  monthLabel,
  formatWeight,
  shareOfVotes,
  voteShare,
  INFRACTION_CATEGORY_LABEL,
  INFRACTION_STATUS_LABEL,
  INFRACTION_STATUS_TAG,
  formatMoney,
  attendanceSummary,
  hoursText,
  weekOf,
  PATROL_STATUS_LABEL,
  PATROL_STATUS_TAG,
  formatCheckpointCode,
  homeSection,
  REQUEST_CATEGORY_LABEL,
  REQUEST_STATUS_LABEL,
  REQUEST_STATUS_TAG,
  requestIsClosed,
  freeSlots,
  halfHourSlots,
  PARCEL_STATE_LABEL,
  PARCEL_STATE_TAG,
  piecesText,
  WORKER_STATE_LABEL,
  EMERGENCY_KIND_LABEL,
  EMERGENCY_OUTCOME_LABEL,
  approvedByText,
  argentinaLocalToIso,
  basisText,
  READ_DECISION_LABEL,
  DEVICE_KIND_LABEL,
  DEVICE_BRAND_LABEL,
  REVIEW_FLAG_LABEL,
  can,
  describeValidity,
  formatCountdown,
  formatDayTime,
  readsText,
  weekdaysText,
  splitTimes,
  patrolScheduleText,
} from '../src/lib/labels';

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

  test('un delivery anunciado por horas dice la franja', () => {
    expect(
      describeValidity({
        ...base,
        kind: 'single',
        validFrom: '2026-12-18',
        validUntil: '2026-12-18',
        timeFrom: '14:00',
        timeUntil: '16:00',
      }),
    ).toBe('El 18/12/2026, de 14:00 a 16:00');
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

describe('cuenta regresiva de una consulta a la UF', () => {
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

describe('quién ve y quién escribe el libro de novedades', () => {
  test('la guardia lo escribe y lo lee', () => {
    expect(can.writeLogbook(['logbook.write', 'movements.register'])).toBe(true);
    expect(can.logbook(['logbook.write', 'movements.register'])).toBe(true);
  });

  test('la administración lo lee sin escribirlo', () => {
    expect(can.logbook(['movements.view_all', 'registry.manage'])).toBe(true);
    expect(can.writeLogbook(['movements.view_all', 'registry.manage'])).toBe(false);
  });

  test('un vecino no lo ve', () => {
    expect(can.logbook(['invitations.create', 'movements.view_own_lot', 'guard_queries.respond'])).toBe(false);
  });
});

describe('fecha y hora de una novedad', () => {
  test('se lee con el día y la hora de Argentina', () => {
    expect(formatDayTime('2026-12-18T17:05:00.000Z')).toBe('18/12/2026 14:05');
    expect(formatDayTime('2026-12-19T02:30:00.000Z')).toBe('18/12/2026 23:30');
  });
});

describe('quién publica y quién lee los comunicados', () => {
  test('la administración los publica y no usa la vista del vecino', () => {
    const admin = ['announcements.publish', 'registry.manage', 'movements.view_all'];
    expect(can.publishAnnouncements(admin)).toBe(true);
    expect(can.readAnnouncements(admin)).toBe(false);
    expect(can.announcements(admin)).toBe(true);
  });

  test('un vecino los lee y no publica', () => {
    const owner = ['invitations.create', 'movements.view_own_lot', 'guard_queries.respond'];
    expect(can.readAnnouncements(owner)).toBe(true);
    expect(can.publishAnnouncements(owner)).toBe(false);
    expect(can.announcements(owner)).toBe(true);
  });

  test('la guardia no tiene comunicados', () => {
    expect(can.announcements(['movements.register', 'movements.view_shift', 'logbook.write'])).toBe(false);
  });
});

describe('cuántos vecinos leyeron un comunicado', () => {
  test.each([
    [0, 0, 'Todavía no hay vecinos con cuenta en el portal'],
    [0, 12, 'Todavía no lo leyó nadie, de 12 vecinos con cuenta'],
    [1, 12, 'Lo leyó 1 de 12 vecinos con cuenta'],
    [5, 12, 'Lo leyeron 5 de 12 vecinos con cuenta'],
    [1, 1, 'Lo leyó el único vecino con cuenta'],
    [12, 12, 'Lo leyeron los 12 vecinos con cuenta'],
    // Alguien que lo leyó puede haber dejado el barrio: la cuenta no pasa del total.
    [13, 12, 'Lo leyeron 13 personas; hoy hay 12 vecinos con cuenta'],
  ])('%i de %i se lee "%s"', (reads, audience, expected) => {
    expect(readsText(reads, audience)).toBe(expected);
  });
});

describe('fecha y hora para programar un comunicado', () => {
  test('lo que se elige en el formulario es hora de Argentina, se abra donde se abra el panel', () => {
    expect(argentinaLocalToIso('2026-12-20T09:00')).toBe('2026-12-20T12:00:00.000Z');
    expect(argentinaLocalToIso('2026-12-31T22:30')).toBe('2027-01-01T01:30:00.000Z');
  });

  test('sin fecha completa no hay nada que programar', () => {
    expect(argentinaLocalToIso('')).toBeNull();
    expect(argentinaLocalToIso('2026-12-20')).toBeNull();
  });
});

describe('quién ve los reportes, la auditoría y las reglas de acceso', () => {
  const admin = ['community.configure', 'registry.manage', 'movements.view_all', 'audit.view', 'audit.view_security'];
  const chief = ['movements.register', 'movements.view_all', 'audit.view_security', 'logbook.write'];
  const guard = ['movements.register', 'movements.view_shift', 'logbook.write'];

  test('la administración ve las tres cosas', () => {
    expect([can.reports(admin), can.audit(admin), can.configure(admin)]).toEqual([true, true, true]);
  });

  test('el jefe de seguridad ve reportes y auditoría, pero no cambia las reglas', () => {
    expect([can.reports(chief), can.audit(chief), can.configure(chief)]).toEqual([true, true, false]);
  });

  test('un guardia no ve ninguna', () => {
    expect([can.reports(guard), can.audit(guard), can.configure(guard)]).toEqual([false, false, false]);
  });
});

describe('por qué se permitió un ingreso', () => {
  const entry = { direction: 'entry' as const, basis: null, invitedBy: null, approvedBy: null, approvalChannel: null, overrideReason: null };

  test.each([
    [{ ...entry, basis: 'registry' as const }, 'Padrón'],
    [{ ...entry, basis: 'authorization' as const, invitedBy: 'Ana Gómez' }, 'Invitación de Ana Gómez'],
    [{ ...entry, basis: 'consultation' as const, approvedBy: 'Beto Gómez', approvalChannel: 'portal' as const }, 'Autorizó Beto Gómez desde el portal'],
    [{ ...entry, basis: 'override' as const, overrideReason: 'Es el plomero de siempre' }, 'Supervisor: Es el plomero de siempre'],
    [{ ...entry, basis: 'work' as const }, 'Obra de la UF'],
    [{ ...entry, basis: 'event' as const, invitedBy: 'Olga Díaz' }, 'Evento de Olga Díaz'],
    [{ ...entry, basis: 'offline' as const }, 'Sin conexión, sin verificar'],
    [{ ...entry, direction: 'exit' as const }, ''],
  ])('%j se lee "%s"', (movement, expected) => {
    expect(basisText(movement)).toBe(expected);
  });
});

describe('quién ve "Mi grupo familiar"', () => {
  test('el titular de la UF, propietario o inquilino', () => {
    expect(can.manageHousehold(['invitations.create', 'movements.view_own_lot', 'household.manage'])).toBe(true);
  });

  test('un conviviente no', () => {
    expect(can.manageHousehold(['invitations.create', 'movements.view_own_lot', 'guard_queries.respond'])).toBe(false);
  });

  test('la administración tampoco: arma el padrón desde la ficha de la UF', () => {
    expect(can.manageHousehold(['household.manage', 'registry.manage', 'users.manage'])).toBe(false);
  });
});

describe('quién ve la lista de bloqueo', () => {
  test('la administración y el jefe de seguridad', () => {
    expect(can.manageBlocks(['blocklist.manage', 'registry.manage'])).toBe(true);
    expect(can.manageBlocks(['blocklist.manage', 'movements.register', 'movements.correct'])).toBe(true);
  });

  test('el guardia no: ve los bloqueos en la búsqueda del puesto', () => {
    expect(can.manageBlocks(['movements.register', 'movements.view_shift', 'logbook.write'])).toBe(false);
  });
});

describe('botón de emergencias', () => {
  test('lo ve el residente, en el portal', () => {
    expect(can.raiseEmergency(['movements.view_own_lot', 'invitations.create', 'emergencies.raise'])).toBe(true);
    expect(can.raiseEmergency(['movements.register', 'emergencies.respond'])).toBe(false);
  });

  test('la guardia las atiende desde el puesto', () => {
    expect(can.respondEmergencies(['movements.register', 'emergencies.respond'])).toBe(true);
    expect(can.respondEmergencies(['emergencies.raise'])).toBe(false);
  });

  test('el historial es de la administración y del jefe de seguridad', () => {
    expect(can.emergencyHistory(['emergencies.view_all', 'registry.manage'])).toBe(true);
    expect(can.emergencyHistory(['emergencies.respond', 'movements.register'])).toBe(false);
  });

  test('cada tipo y cada cierre se leen en castellano', () => {
    expect(EMERGENCY_KIND_LABEL.medical).toBe('Emergencia médica');
    expect(EMERGENCY_KIND_LABEL.security).toBe('Robo o intrusión');
    expect(EMERGENCY_KIND_LABEL.fire).toBe('Incendio');
    expect(EMERGENCY_KIND_LABEL.other).toBe('Otra emergencia');
    expect(EMERGENCY_OUTCOME_LABEL.false_alarm).toBe('Falsa alarma');
    expect(EMERGENCY_OUTCOME_LABEL.cancelled).toBe('Cancelada por quien avisó');
  });
});

describe('obras y contratistas', () => {
  test('las administra la administración y su personal', () => {
    expect(can.manageWorks(['works.manage', 'registry.manage'])).toBe(true);
    expect(can.manageWorks(['movements.register', 'blocklist.manage'])).toBe(false);
  });

  test('el puesto lee por qué un obrero no puede entrar hoy', () => {
    expect(WORKER_STATE_LABEL.insurance_expired).toBe('Seguro vencido');
    expect(WORKER_STATE_LABEL.out_of_schedule).toBe('Fuera del día u horario de la obra');
    expect(WORKER_STATE_LABEL.upcoming).toBe('La obra todavía no empezó');
    expect(WORKER_STATE_LABEL.ended).toBe('La obra venció');
  });
});

describe('lo que se marca para que revise el supervisor', () => {
  test('lo registrado sin conexión dice por qué se marcó', () => {
    expect(REVIEW_FLAG_LABEL.offline_unverified).toBe('se registró sin conexión y no se pudo verificar');
    expect(REVIEW_FLAG_LABEL.offline_blocked).toBe('se registró sin conexión y tenía prohibido el ingreso');
  });
});

describe('equipos del acceso', () => {
  test('la pantalla de equipos la ve quien los administra', () => {
    expect(can.manageDevices(['devices.manage'])).toBe(true);
    expect(can.manageDevices(['movements.register'])).toBe(false);
  });

  test('qué decidió SurPass con cada lectura, dicho para el guardia', () => {
    expect(READ_DECISION_LABEL).toEqual({
      opened: 'Abrió',
      guard: 'Decidí vos',
      refused: 'Bloqueado',
      no_shift: 'Sin guardia',
      repeat: 'Repetida',
    });
    expect(DEVICE_KIND_LABEL.plate_camera).toBe('Cámara de patentes');
    expect(DEVICE_BRAND_LABEL.hikvision).toBe('Hikvision');
  });
});

describe('paquetería', () => {
  test('la pantalla de paquetes la ven la guardia y quien ve todo el barrio; los vecinos tienen la suya', () => {
    expect(can.parcels(['parcels.receive'])).toBe(true);
    expect(can.parcels(['parcels.view_all'])).toBe(true);
    expect(can.parcels(['parcels.view_own_lot'])).toBe(false);
    expect(can.receiveParcels(['parcels.receive'])).toBe(true);
    expect(can.receiveParcels(['parcels.view_all'])).toBe(false);
    expect(can.ownParcels(['parcels.view_own_lot'])).toBe(true);
    expect(can.ownParcels(['parcels.receive'])).toBe(false);
  });

  test('cómo está cada paquete, dicho para el vecino y la guardia', () => {
    expect(PARCEL_STATE_LABEL).toEqual({
      waiting: 'En la guardia',
      picked_up: 'Retirado',
      returned: 'Devuelto',
      mistake: 'Anulado',
    });
    expect(PARCEL_STATE_TAG.waiting).toBe('dorada');
    expect(PARCEL_STATE_TAG.picked_up).toBe('verde');
  });

  test('los bultos se cuentan en castellano', () => {
    expect(piecesText(1)).toBe('1 bulto');
    expect(piecesText(3)).toBe('3 bultos');
  });
});

describe('reservas de espacios comunes', () => {
  test('la pantalla de espacios la ve la administración; la de reservas, los vecinos', () => {
    expect(can.manageAmenities(['amenities.manage'])).toBe(true);
    expect(can.manageAmenities(['amenities.book'])).toBe(false);
    expect(can.book(['amenities.book'])).toBe(true);
    expect(can.book(['amenities.manage'])).toBe(false);
  });

  test('los horarios para elegir van de media hora en media hora, dentro del horario del espacio', () => {
    expect(halfHourSlots('08:00', '10:00')).toEqual(['08:00', '08:30', '09:00', '09:30', '10:00']);
    expect(halfHourSlots('21:30', '23:30')).toEqual(['21:30', '22:00', '22:30', '23:00', '23:30']);
  });

  test('los ratos libres de un día salen del horario del espacio menos lo reservado', () => {
    expect(
      freeSlots('08:00', '23:30', [
        { from: '10:00', until: '12:00' },
        { from: '20:00', until: '23:30' },
      ]),
    ).toEqual([
      { from: '08:00', until: '10:00' },
      { from: '12:00', until: '20:00' },
    ]);
    expect(freeSlots('08:00', '12:00', [])).toEqual([{ from: '08:00', until: '12:00' }]);
    expect(freeSlots('08:00', '12:00', [{ from: '08:00', until: '12:00' }])).toEqual([]);
  });
});

describe('pedidos y reclamos', () => {
  test('la administración ve la bandeja; el vecino, sus pedidos', () => {
    expect(can.manageRequests(['requests.manage'])).toBe(true);
    expect(can.manageRequests(['requests.create'])).toBe(false);
    expect(can.createRequests(['requests.create'])).toBe(true);
    expect(can.createRequests(['requests.manage'])).toBe(false);
    expect(can.requests(['requests.create'])).toBe(true);
    expect(can.requests(['requests.manage'])).toBe(true);
    expect(can.requests(['parcels.receive', 'logbook.write'])).toBe(false);
  });

  test('cada tipo y cada estado se dicen en castellano', () => {
    expect(REQUEST_CATEGORY_LABEL).toEqual({
      maintenance: 'Mantenimiento',
      security: 'Seguridad',
      administration: 'Administración y expensas',
      neighbors: 'Convivencia',
      other: 'Otro',
    });
    expect(REQUEST_STATUS_LABEL).toEqual({
      open: 'Abierto',
      in_progress: 'En curso',
      resolved: 'Resuelto',
      rejected: 'Rechazado',
    });
    expect(REQUEST_STATUS_TAG.open).toBe('dorada');
    expect(REQUEST_STATUS_TAG.resolved).toBe('verde');
    expect(REQUEST_STATUS_TAG.rejected).toBe('roja');
  });

  test('la intendencia, que solo atiende pedidos, entra directo a la bandeja', () => {
    expect(homeSection(['requests.manage'])).toBe('pedidos');
    expect(homeSection(['requests.manage', 'registry.manage'])).toBe('padron');
  });

  test('resuelto o rechazado, el pedido está cerrado', () => {
    expect(requestIsClosed('resolved')).toBe(true);
    expect(requestIsClosed('rejected')).toBe(true);
    expect(requestIsClosed('open')).toBe(false);
    expect(requestIsClosed('in_progress')).toBe(false);
  });
});

describe('rondas', () => {
  test('quién arma los puntos, quién ve las rondas y quién las hace', () => {
    expect(can.managePatrols(['patrols.manage', 'patrols.view_all'])).toBe(true);
    expect(can.managePatrols(['patrols.view_all'])).toBe(false);
    expect(can.patrols(['patrols.view_all'])).toBe(true);
    expect(can.patrols(['patrols.manage'])).toBe(true);
    expect(can.patrols(['patrols.walk'])).toBe(false);
    expect(can.walkPatrols(['patrols.walk'])).toBe(true);
    expect(can.walkPatrols(['patrols.view_all'])).toBe(false);
  });

  test('el vecino y la administración entran al inicio; la guardia, a su puesto', () => {
    expect(homeSection(['movements.view_own_lot', 'invitations.create'])).toBe('inicio');
    expect(homeSection(['movements.view_all', 'registry.manage', 'users.manage'])).toBe('inicio');
    expect(homeSection(['fees.manage'])).toBe('inicio');
    expect(homeSection(['movements.register', 'movements.view_all'])).toBe('guardia');
  });

  test('el rondín, que solo hace rondas, entra directo a su ronda', () => {
    expect(homeSection(['patrols.walk'])).toBe('ronda');
    expect(homeSection(['patrols.walk', 'movements.register'])).toBe('guardia');
  });

  test('cómo terminó cada ronda, en castellano', () => {
    expect(PATROL_STATUS_LABEL).toEqual({ in_progress: 'En curso', completed: 'Completa', incomplete: 'Incompleta' });
    expect(PATROL_STATUS_TAG.completed).toBe('verde');
    expect(PATROL_STATUS_TAG.incomplete).toBe('roja');
  });

  test('el código del punto se muestra en grupos, fácil de copiar', () => {
    expect(formatCheckpointCode('PCK7QM2XPA')).toBe('PC K7QM 2XPA');
  });
});

describe('presentismo', () => {
  const base = { late: false, lateMinutes: 0, leftEarly: false, onDuty: false };

  test('arman el cuadrante la administración y el jefe de seguridad', () => {
    expect(can.attendance(['attendance.manage'])).toBe(true);
    expect(can.attendance(['patrols.view_all', 'movements.register'])).toBe(false);
  });

  test('cómo se cumplió cada turno, en castellano y con su color', () => {
    expect(attendanceSummary({ ...base, status: 'upcoming' })).toEqual({ text: 'Por venir', tag: '' });
    expect(attendanceSummary({ ...base, status: 'absent' })).toEqual({ text: 'Faltó', tag: 'roja' });
    expect(attendanceSummary({ ...base, status: 'on_leave', leave: { id: 'l', kind: 'vacation' } })).toEqual({
      text: 'Vacaciones',
      tag: '',
    });
    expect(attendanceSummary({ ...base, status: 'present', leave: { id: 'l', kind: 'day_off' } })).toEqual({
      text: 'Presente',
      tag: 'verde',
    });
    expect(attendanceSummary({ ...base, status: 'present' })).toEqual({ text: 'Presente', tag: 'verde' });
    expect(attendanceSummary({ ...base, status: 'present', onDuty: true })).toEqual({ text: 'En el puesto', tag: 'verde' });
    expect(attendanceSummary({ ...base, status: 'present', late: true, lateMinutes: 25 })).toEqual({
      text: 'Llegó tarde (25 min)',
      tag: 'dorada',
    });
    expect(attendanceSummary({ ...base, status: 'present', late: true, lateMinutes: 25, leftEarly: true })).toEqual({
      text: 'Llegó tarde (25 min), se fue antes',
      tag: 'dorada',
    });
    expect(attendanceSummary({ ...base, status: 'present', leftEarly: true })).toEqual({ text: 'Se fue antes', tag: 'dorada' });
  });

  test('las horas trabajadas se leen como en un reloj', () => {
    expect(hoursText(460)).toBe('7:40');
    expect(hoursText(5)).toBe('0:05');
    expect(hoursText(0)).toBe('0:00');
  });

  test('la semana de un día va de lunes a domingo', () => {
    expect(weekOf('2026-12-19')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(weekOf('2026-12-14')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(weekOf('2026-12-20')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(weekOf('2027-01-01')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  });
});

describe('infracciones', () => {
  test('quién labra actas, quién las ve, quién las resuelve y quién ve las de su UF', () => {
    expect(can.reportInfractions(['infractions.report'])).toBe(true);
    expect(can.infractions(['infractions.view_all'])).toBe(true);
    expect(can.infractions(['infractions.report'])).toBe(false);
    expect(can.decideInfractions(['infractions.manage'])).toBe(true);
    expect(can.decideInfractions(['infractions.view_all'])).toBe(false);
    expect(can.ownInfractions(['infractions.view_own_lot'])).toBe(true);
    expect(can.ownInfractions(['infractions.view_own_lot', 'infractions.view_all'])).toBe(false);
  });

  test('cada tipo y cada estado en castellano', () => {
    expect(INFRACTION_CATEGORY_LABEL.noise).toBe('Ruidos molestos');
    expect(Object.keys(INFRACTION_CATEGORY_LABEL)).toEqual(['noise', 'speeding', 'pets', 'works', 'waste', 'parking', 'other']);
    expect(INFRACTION_STATUS_LABEL).toEqual({
      pending: 'Pendiente',
      appealed: 'Con descargo',
      fined: 'Multa',
      warning: 'Apercibimiento',
      dismissed: 'Anulada',
    });
    expect(INFRACTION_STATUS_TAG.fined).toBe('roja');
    expect(INFRACTION_STATUS_TAG.dismissed).toBe('verde');
  });

  test('el monto de una multa se lee en pesos', () => {
    expect(formatMoney(50000.5)).toBe('$ 50.000,50');
    expect(formatMoney(1200)).toBe('$ 1.200,00');
  });
});

describe('encuestas y votaciones', () => {
  test('la administración las publica; el vecino vota', () => {
    expect(can.managePolls(['polls.manage'])).toBe(true);
    expect(can.votePolls(['polls.vote'])).toBe(true);
    expect(can.polls(['polls.vote'])).toBe(true);
    expect(can.polls(['movements.register'])).toBe(false);
  });

  test('el resultado dice votos y porcentaje redondeado', () => {
    expect(voteShare(2, 3)).toBe('2 votos (67 %)');
    expect(voteShare(1, 3)).toBe('1 voto (33 %)');
    expect(voteShare(0, 0)).toBe('0 votos');
  });

  test('en una votación por coeficiente, dice el coeficiente con coma y la parte de lo votado', () => {
    expect(formatWeight(12.5)).toBe('12,5');
    expect(formatWeight(33.333333)).toBe('33,33');
    expect(shareOfVotes(50, 90)).toBe('50 de coeficiente (56 %)');
    expect(shareOfVotes(0, 0)).toBe('0 de coeficiente');
  });
});

describe('expensas', () => {
  test('la administración liquida; el vecino ve su cuenta', () => {
    expect(can.manageFees(['fees.manage'])).toBe(true);
    expect(can.ownFees(['fees.view_own_lot'])).toBe(true);
    expect(can.ownFees(['fees.view_own_lot', 'fees.manage'])).toBe(false);
    expect(can.fees(['movements.register'])).toBe(false);
  });

  test('el saldo se dice en palabras', () => {
    expect(balanceText(12500.5)).toBe('Debe $ 12.500,50');
    expect(balanceText(0)).toBe('Al día');
    expect(balanceText(-300)).toBe('Saldo a favor $ 300,00');
  });

  test('un monto se escribe como en Argentina', () => {
    expect(parseMoney('85.000')).toBe(85000);
    expect(parseMoney('1.234.567,89')).toBe(1234567.89);
    expect(parseMoney('92000,5')).toBe(92000.5);
    expect(parseMoney('$ 1.500')).toBe(1500);
    expect(parseMoney('120.50')).toBe(120.5);
    expect(parseMoney('  ')).toBeNull();
    expect(parseMoney('mucho')).toBeNaN();
  });

  test('un coeficiente o un porcentaje se escribe con coma o con punto decimal', () => {
    expect(parseDecimal('33,333333')).toBe(33.333333);
    expect(parseDecimal('2.5')).toBe(2.5);
    expect(parseDecimal(' 5 ')).toBe(5);
    expect(parseDecimal('')).toBeNull();
    expect(parseDecimal('mucho')).toBeNaN();
  });

  test('el coeficiente de una UF se lee con coma y sin ceros de más', () => {
    expect(formatShare(33.333333)).toBe('33,333333 %');
    expect(formatShare(12.5)).toBe('12,5 %');
    expect(formatShare(null)).toBe('Sin coeficiente');
  });

  test('el interés por mora tiene su nombre en la cuenta de la UF', () => {
    expect(LEDGER_KIND_LABEL.interest).toBe('Interés por mora');
  });

  test('la administración no registra a mano un pago de Mercado Pago: entra solo', () => {
    expect(MANUAL_PAYMENT_METHODS).toEqual(['transfer', 'cash', 'check', 'other']);
  });

  test('después de pagar en línea, el vecino lee en qué quedó su pago', () => {
    const intent = { lotCode: '10', amount: 85000, provider: 'mercadopago' as const, paid: false };
    expect(onlinePaymentText({ ...intent, paid: true })).toBe(
      'Tu pago de $ 85.000,00 entró a la cuenta de la UF 10.',
    );
    expect(onlinePaymentText(intent)).toBe(
      'Mercado Pago todavía no avisó tu pago de $ 85.000,00. Apenas lo apruebe entra solo a la cuenta de la UF 10: puede tardar unos minutos.',
    );
    expect(onlinePaymentText({ ...intent, provider: 'simulator' })).toBe(
      'Tu pago simulado de $ 85.000,00 todavía no se aprobó.',
    );
  });

  test('la facturación del mes se resume sin contar lo anulado', () => {
    const inv = (total: number, status: 'pending' | 'paid' | 'void') => ({ total, status });
    expect(invoiceSummary([])).toBe('Todavía no hay facturas de este mes.');
    expect(invoiceSummary([inv(257000, 'paid'), inv(7000, 'pending'), inv(101200, 'void')])).toBe(
      '2 facturas por $ 264.000,00: cobrado $ 257.000,00, pendiente $ 7.000,00.',
    );
    expect(invoiceSummary([inv(7000, 'pending')])).toBe(
      '1 factura por $ 7.000,00: cobrado $ 0,00, pendiente $ 7.000,00.',
    );
    expect(INVOICE_STATUS_LABEL).toEqual({ pending: 'Pendiente', paid: 'Pagada', void: 'Anulada' });
  });

  test('el mes se lee en castellano', () => {
    expect(monthLabel('2027-01')).toBe('Enero 2027');
    expect(monthLabel('2026-12')).toBe('Diciembre 2026');
  });
});

describe('orden de las invitaciones vigentes', () => {
  const inv = (id: string, kind: 'single' | 'range' | 'permanent', validFrom: string, createdAt: string) =>
    ({ id, kind, validFrom, createdAt }) as Authorization;

  test('primero la que rige antes: la de hoy va antes que la de mañana aunque se haya cargado después', () => {
    const list = [
      inv('manana', 'single', '2026-12-20', '2026-12-19T10:00:00Z'),
      inv('hoy', 'single', '2026-12-19', '2026-12-19T12:00:00Z'),
      inv('permanente', 'permanent', '2026-01-01', '2026-12-19T13:00:00Z'),
      inv('rango', 'range', '2026-12-18', '2026-12-19T09:00:00Z'),
    ];
    expect(byWhenItApplies(list).map((a) => a.id)).toEqual(['rango', 'hoy', 'manana', 'permanente']);
  });
});

describe('horarios de las rondas', () => {
  test('separa los horarios escritos con coma, espacios o punto y coma, y les pone el cero', () => {
    expect(splitTimes(' 8:00, 14:30;22:00  ')).toEqual(['08:00', '14:30', '22:00']);
    expect(splitTimes('')).toEqual([]);
    // Lo que no parece una hora pasa tal cual: la API dice qué está mal.
    expect(splitTimes('8 hs')).toEqual(['8', 'hs']);
  });

  test('dice los días y horarios en una línea', () => {
    expect(patrolScheduleText([1, 2, 3, 4, 5], ['08:00', '22:00'])).toBe('Lunes a viernes a las 08:00 y 22:00');
    expect(patrolScheduleText([1, 2, 3, 4, 5, 6, 7], ['23:00'])).toBe('Todos los días a las 23:00');
    expect(patrolScheduleText([1, 2, 3, 4, 5, 6, 7], [])).toBe('Sin horarios: se hace cuando haga falta');
  });
});

describe('si el agente del barrio está hablando con el equipo', () => {
  const { agentStatus } = require('../src/lib/labels') as typeof import('../src/lib/labels');

  test('conectado', () => {
    expect(agentStatus({ agentOnline: true, agentSeenAt: '2026-12-27T19:00:00Z' })).toEqual({
      online: true,
      text: 'Conectado con el agente del barrio',
    });
  });

  test('sin conexión, con la última vez en hora de Argentina', () => {
    expect(agentStatus({ agentOnline: false, agentSeenAt: '2026-12-27T19:05:00Z' })).toEqual({
      online: false,
      text: 'Sin conexión con el agente desde el 27/12/2026 16:05',
    });
  });

  test('nunca se conectó', () => {
    expect(agentStatus({ agentOnline: false, agentSeenAt: null })).toEqual({
      online: false,
      text: 'El agente del barrio todavía no se conectó',
    });
  });
});
