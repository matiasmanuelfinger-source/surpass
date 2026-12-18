import { normalizeDocumentNumber, normalizePlate } from '../src/registry/normalize';

describe('normalización de documentos', () => {
  test.each([
    ['30.111.222', '30111222'],
    [' 30 111 222 ', '30111222'],
    ['30-111-222', '30111222'],
    ['aab123456', 'AAB123456'],
    ['', ''],
  ])('%p se guarda como %p', (input, expected) => {
    expect(normalizeDocumentNumber(input)).toBe(expected);
  });
});

describe('normalización de patentes', () => {
  test.each([
    ['ab 123 cd', 'AB123CD'],
    ['abc-123', 'ABC123'],
    [' AB123CD ', 'AB123CD'],
    ['a.b.1.2.3.c.d', 'AB123CD'],
  ])('%p se guarda como %p', (input, expected) => {
    expect(normalizePlate(input)).toBe(expected);
  });

  test('conserva los caracteres que no son separadores, para que la validación los rechace', () => {
    expect(normalizePlate('AB#12')).toBe('AB#12');
  });
});
