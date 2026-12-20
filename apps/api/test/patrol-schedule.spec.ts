import { DayPatrol, ScheduledRoute, slotsOfDay } from '../src/patrols/patrol-schedule';

/**
 * Rondas programadas: cada recorrido puede tener días y horarios. Una ronda cuenta para el
 * horario si empezó desde 15 minutos antes hasta 30 después; si pasaron los 30 y nadie la
 * empezó, la ronda de ese horario no se hizo. Cada ronda cuenta para un solo horario.
 */
describe('rondas programadas del día', () => {
  // Lunes 14 de diciembre de 2026, en hora de Argentina.
  const day = { date: '2026-12-14', weekday: 1 };
  const at = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00-03:00`);
  const perimeter: ScheduledRoute = { id: 'r1', name: 'Perímetro', weekdays: [1, 2, 3, 4, 5], times: ['22:00', '08:00'] };
  const patrol = (startedAt: string, endedAt: string | null = null, routeId = 'r1', id = startedAt): DayPatrol => ({
    id,
    routeId,
    guardName: 'Rita Rondín',
    startedAt: at(startedAt),
    endedAt: endedAt ? at(endedAt) : null,
  });

  test('ordena los horarios y antes de la hora están por venir', () => {
    const slots = slotsOfDay([perimeter], [], day, at('07:00'));
    expect(slots.map((s) => [s.time, s.state])).toEqual([
      ['08:00', 'upcoming'],
      ['22:00', 'upcoming'],
    ]);
  });

  test('desde 15 minutos antes hasta 30 después, le toca; después, no se hizo', () => {
    expect(slotsOfDay([perimeter], [], day, at('07:45'))[0].state).toBe('due');
    expect(slotsOfDay([perimeter], [], day, at('08:30'))[0].state).toBe('due');
    expect(slotsOfDay([perimeter], [], day, at('08:31'))[0].state).toBe('missed');
  });

  test('una ronda dentro de la ventana la cubre: en curso o hecha', () => {
    const running = slotsOfDay([perimeter], [patrol('08:10')], day, at('08:20'))[0];
    expect(running).toMatchObject({ state: 'in_progress', patrol: { guardName: 'Rita Rondín' } });
    const done = slotsOfDay([perimeter], [patrol('07:50', '08:25')], day, at('09:00'))[0];
    expect(done).toMatchObject({ state: 'done', patrol: { startedAt: at('07:50'), endedAt: at('08:25') } });
  });

  test('una ronda fuera de la ventana no cuenta', () => {
    const slots = slotsOfDay([perimeter], [patrol('07:40', '08:00'), patrol('08:40', '09:00')], day, at('10:00'));
    expect(slots[0]).toMatchObject({ state: 'missed', patrol: null });
  });

  test('una misma ronda no cubre dos horarios cercanos', () => {
    const tight: ScheduledRoute = { ...perimeter, times: ['08:00', '08:20'] };
    const slots = slotsOfDay([tight], [patrol('08:10', '08:30')], day, at('09:00'));
    expect(slots.map((s) => s.state)).toEqual(['done', 'missed']);
  });

  test('la ronda de otro recorrido no cuenta', () => {
    expect(slotsOfDay([perimeter], [patrol('08:00', null, 'r2')], day, at('09:00'))[0].state).toBe('missed');
  });

  test('un día que no está en el recorrido no tiene rondas, y sin horarios tampoco', () => {
    expect(slotsOfDay([perimeter], [], { date: '2026-12-13', weekday: 7 }, at('09:00'))).toEqual([]);
    expect(slotsOfDay([{ ...perimeter, times: [] }], [], day, at('09:00'))).toEqual([]);
  });

  test('a la misma hora, por nombre del recorrido', () => {
    const other: ScheduledRoute = { id: 'r0', name: 'Club house', weekdays: [1], times: ['08:00'] };
    expect(slotsOfDay([perimeter, other], [], day, at('07:00')).map((s) => s.routeName)).toEqual([
      'Club house',
      'Perímetro',
      'Perímetro',
    ]);
  });
});
