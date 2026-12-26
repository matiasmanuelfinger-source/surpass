import { countsText, majorityRule, majorityText, optionText, participationText, quorumText } from '../src/lib/polls';
import type { Poll } from '../src/lib/types';

const poll = (change: Partial<Poll> = {}): Poll => ({
  id: 'p',
  title: '¿Cambiamos el portón?',
  description: null,
  kind: 'per_unit',
  closesAt: '2026-12-27T23:00:00Z',
  createdAt: '2026-12-20T12:00:00Z',
  createdByName: 'Ada',
  status: 'closed',
  closedAt: '2026-12-27T23:00:00Z',
  closedByName: null,
  options: [],
  results: [],
  votes: 3,
  weighting: 'unit',
  quorumPercent: null,
  eligibleUnits: 4,
  eligibleShare: null,
  participation: { units: 3, share: null },
  quorumReached: null,
  majority: 'plurality',
  majorityBase: 'votes',
  majorityReached: null,
  winnerOptionId: null,
  countsAgree: null,
  ...change,
});

describe('cómo se dice el resultado de una votación', () => {
  test('cuántas UF votaron de las habilitadas', () => {
    expect(participationText(poll())).toBe('Votaron 3 UF de 4 habilitadas');
    expect(participationText(poll({ votes: 1 }))).toBe('Votó 1 UF de 4 habilitadas');
  });

  test('por superficie, los m² que votaron y los de cada opción', () => {
    const p = poll({ weighting: 'area', eligibleShare: 2000, participation: { units: 2, share: 1500 } });
    expect(participationText(p)).toBe('Votaron 3 UF de 4 habilitadas, 1.500 de 2.000 m²');
    expect(optionText(p, 1, 1200)).toBe('1 voto · 1.200 m² (80 %)');
    expect(majorityRule(poll({ weighting: 'area', majority: 'absolute' }))).toBe(
      'Más de la mitad de los votos emitidos (por superficie)',
    );
  });

  test('por coeficiente, también cuánto coeficiente votó', () => {
    const p = poll({ weighting: 'share', eligibleShare: 90, participation: { units: 3, share: 62.5 } });
    expect(participationText(p)).toBe('Votaron 3 UF de 4 habilitadas, 62,5 de 90 de coeficiente');
    expect(optionText(p, 1, 50)).toBe('1 voto · 50 de coeficiente (80 %)');
  });

  test('en una encuesta cuenta residentes, sin UF habilitadas', () => {
    expect(participationText(poll({ kind: 'per_person', eligibleUnits: null, votes: 1 }))).toBe('Votó 1 residente');
  });

  test('un voto por UF dice votos y porcentaje', () => {
    expect(optionText(poll(), 2, null)).toBe('2 votos (67 %)');
  });

  test('el quórum en palabras: lo dice la API, acá solo se lee', () => {
    expect(quorumText(poll())).toBeNull();
    expect(quorumText(poll({ quorumReached: true }))).toBe('Se llegó al quórum.');
    expect(quorumText(poll({ quorumReached: false }))).toBe(
      'No se llegó al quórum: el resultado no vale y no gana ninguna opción.',
    );
    expect(quorumText(poll({ quorumReached: false, status: 'open' }))).toBe('Todavía no se llegó al quórum.');
  });
});

describe('la mayoría para ganar', () => {
  test('sin mayoría especial no se dice nada', () => {
    expect(majorityRule(poll())).toBeNull();
    expect(majorityText(poll())).toBeNull();
  });

  test('la regla en palabras, sobre lo votado o sobre todo lo habilitado', () => {
    expect(majorityRule(poll({ majority: 'two_thirds' }))).toBe('Dos tercios de los votos emitidos');
    expect(majorityRule(poll({ majority: 'absolute', majorityBase: 'eligible' }))).toBe(
      'Más de la mitad de todas las UF habilitadas',
    );
    expect(majorityRule(poll({ majority: 'two_thirds', weighting: 'share' }))).toBe(
      'Dos tercios de los votos emitidos (por coeficiente)',
    );
    expect(majorityRule(poll({ majority: 'unanimous' }))).toBe('Unanimidad de los votos emitidos');
  });

  test('si se juntó o no, como lo dice la API', () => {
    expect(majorityText(poll({ majority: 'two_thirds', majorityReached: true }))).toBe(
      'La opción ganadora juntó dos tercios de los votos emitidos.',
    );
    expect(majorityText(poll({ majority: 'two_thirds', majorityReached: false }))).toBe(
      'Ninguna opción juntó dos tercios de los votos emitidos: no gana ninguna.',
    );
  });
});

describe('doble exigencia: por UF y por coeficiente a la vez', () => {
  const both = (change: Partial<Poll> = {}) =>
    poll({ weighting: 'both', eligibleUnits: 3, eligibleShare: 90, participation: { units: 3, share: 90 }, ...change });

  test('dice las dos cuentas de cada opción', () => {
    expect(participationText(both())).toBe('Votaron 3 UF de 3 habilitadas, 90 de 90 de coeficiente');
    expect(optionText(both(), 2, 75)).toBe('2 votos (67 %) · 75 de coeficiente (83 %)');
  });

  test('la mayoría se pide de las dos maneras', () => {
    expect(majorityRule(both({ majority: 'two_thirds' }))).toBe(
      'Dos tercios de los votos emitidos (por UF y por coeficiente)',
    );
  });

  test('si por UF ganó una y por coeficiente otra, lo dice', () => {
    expect(countsText(both({ countsAgree: false }))).toBe(
      'Por UF y por coeficiente no ganó la misma opción: no gana ninguna.',
    );
    expect(countsText(both({ countsAgree: true }))).toBeNull();
    expect(countsText(poll())).toBeNull();
  });
});
