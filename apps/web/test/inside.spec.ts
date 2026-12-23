import { filterInside, insideCategories } from '../src/lib/inside';
import type { InsideEntry } from '../src/lib/types';

const entry = (over: Partial<InsideEntry>) =>
  ({
    entryId: over.fullName ?? 'x',
    fullName: 'Sin Nombre',
    documentNumber: null,
    category: 'visit',
    lotCode: '1',
    plate: null,
    overdue: false,
    pastCurfew: false,
    ...over,
  }) as InsideEntry;

const inside = [
  entry({ fullName: 'José Pérez', documentNumber: '30111222', category: 'visit', lotCode: '12', plate: 'AB123CD' }),
  entry({ fullName: 'Marta Gómez', category: 'provider', lotCode: '7', overdue: true }),
  entry({ fullName: 'Luis Ríos', category: 'employee', lotCode: '12', pastCurfew: true }),
  entry({ fullName: 'Ana Sosa', category: 'visit', lotCode: '3' }),
];
const names = (list: InsideEntry[]) => list.map((e) => e.fullName);

describe('filtros de «Adentro ahora»', () => {
  test('sin filtros quedan todos', () => {
    expect(filterInside(inside, {})).toHaveLength(4);
  });

  test('busca por nombre sin acentos ni mayúsculas', () => {
    expect(names(filterInside(inside, { text: 'perez' }))).toEqual(['José Pérez']);
    expect(names(filterInside(inside, { text: 'RIOS' }))).toEqual(['Luis Ríos']);
  });

  test('busca por documento con o sin puntos, por patente con espacios y por UF exacta', () => {
    expect(names(filterInside(inside, { text: '30.111.222' }))).toEqual(['José Pérez']);
    expect(names(filterInside(inside, { text: 'ab 123' }))).toEqual(['José Pérez']);
    expect(names(filterInside(inside, { text: '12' }))).toEqual(['José Pérez', 'Luis Ríos']);
    expect(names(filterInside(inside, { text: '1' }))).toEqual([]);
  });

  test('por tipo de ingreso', () => {
    expect(names(filterInside(inside, { category: 'visit' }))).toEqual(['José Pérez', 'Ana Sosa']);
  });

  test('solo los que pasaron su permanencia o el toque de queda', () => {
    expect(names(filterInside(inside, { late: true }))).toEqual(['Marta Gómez', 'Luis Ríos']);
  });

  test('los filtros se suman', () => {
    expect(names(filterInside(inside, { late: true, text: '12' }))).toEqual(['Luis Ríos']);
  });

  test('ofrece solo los tipos que hay adentro, en el orden de siempre', () => {
    expect(insideCategories(inside)).toEqual(['employee', 'provider', 'visit']);
  });
});
