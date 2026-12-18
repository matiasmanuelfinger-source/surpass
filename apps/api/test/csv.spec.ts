import { parseCsv } from '../src/registry/csv';

describe('lectura de planillas CSV', () => {
  test('separa campos por coma', () => {
    expect(parseCsv('lote,nombre\n12,Ana Pérez\n')).toEqual([
      ['lote', 'nombre'],
      ['12', 'Ana Pérez'],
    ]);
  });

  test('detecta el punto y coma que usa Excel en Argentina', () => {
    expect(parseCsv('lote;nombre\n12;Pérez, Ana\n')).toEqual([
      ['lote', 'nombre'],
      ['12', 'Pérez, Ana'],
    ]);
  });

  test('detecta la tabulación como separador', () => {
    expect(parseCsv('lote\tnombre\n12\tAna\n')).toEqual([
      ['lote', 'nombre'],
      ['12', 'Ana'],
    ]);
  });

  test('un campo entre comillas puede contener el separador', () => {
    expect(parseCsv('lote,nombre\n12,"Pérez, Ana"\n')).toEqual([
      ['lote', 'nombre'],
      ['12', 'Pérez, Ana'],
    ]);
  });

  test('dos comillas seguidas dentro de un campo son una comilla', () => {
    expect(parseCsv('a,b\n1,"Juan ""Tito"" Gómez"\n')).toEqual([
      ['a', 'b'],
      ['1', 'Juan "Tito" Gómez'],
    ]);
  });

  test('un campo entre comillas puede contener un salto de línea', () => {
    expect(parseCsv('a,b\n1,"línea uno\nlínea dos"\n2,x\n')).toEqual([
      ['a', 'b'],
      ['1', 'línea uno\nlínea dos'],
      ['2', 'x'],
    ]);
  });

  test('acepta saltos de línea de Windows', () => {
    expect(parseCsv('a;b\r\n1;2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  test('ignora la marca de orden de bytes del comienzo', () => {
    expect(parseCsv('\uFEFFlote;nombre\n1;Ana')).toEqual([
      ['lote', 'nombre'],
      ['1', 'Ana'],
    ]);
  });

  test('la última fila no necesita salto de línea', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  test('una línea vacía en el medio se conserva para no correr la numeración de filas', () => {
    expect(parseCsv('a,b\n\n1,2\n')).toEqual([['a', 'b'], [''], ['1', '2']]);
  });

  test('un texto vacío no tiene filas', () => {
    expect(parseCsv('')).toEqual([]);
  });
});
