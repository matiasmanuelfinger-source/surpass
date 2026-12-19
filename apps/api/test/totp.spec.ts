import { base32Encode, matchingStep, otpauthUrl, totpAt } from '../src/auth/totp';

/**
 * Códigos de un solo uso por tiempo (RFC 6238), los que muestran Google Authenticator y las demás
 * apps: seis números que cambian cada 30 segundos.
 */
describe('códigos por tiempo', () => {
  // Clave y valores de prueba del anexo B de la RFC 6238 (SHA-1), en sus últimos seis dígitos.
  const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
  const step = (unixSeconds: number) => Math.floor(unixSeconds / 30);

  test.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('a los %i segundos el código es %s', (seconds, code) => {
    expect(totpAt(RFC_SECRET, step(seconds))).toBe(code);
  });

  test('acepta el código de ahora, el de recién y el que viene, y dice de qué momento es', () => {
    const now = step(1111111111);
    expect(matchingStep(RFC_SECRET, totpAt(RFC_SECRET, now), now)).toBe(now);
    expect(matchingStep(RFC_SECRET, totpAt(RFC_SECRET, now - 1), now)).toBe(now - 1);
    expect(matchingStep(RFC_SECRET, totpAt(RFC_SECRET, now + 1), now)).toBe(now + 1);
  });

  test('rechaza un código de hace más de un minuto, uno inventado o uno mal escrito', () => {
    const now = step(1111111111);
    expect(matchingStep(RFC_SECRET, totpAt(RFC_SECRET, now - 2), now)).toBeNull();
    expect(matchingStep(RFC_SECRET, '000000', now)).toBeNull();
    expect(matchingStep(RFC_SECRET, '12345', now)).toBeNull();
    expect(matchingStep(RFC_SECRET, 'abcdef', now)).toBeNull();
  });

  test('acepta el código con espacios en el medio, como lo muestran algunas apps', () => {
    const now = step(59);
    expect(matchingStep(RFC_SECRET, '287 082', now)).toBe(now);
  });

  test('la clave se escribe en base32, como la piden las apps', () => {
    expect(base32Encode(Buffer.from('12345678901234567890', 'ascii'))).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Encode(Buffer.from('f', 'ascii'))).toBe('MY');
  });

  test('el enlace para la app lleva la cuenta, la clave y el nombre SurPass', () => {
    const url = otpauthUrl('ana@example.com', 'GEZDGNBV');
    expect(url).toBe('otpauth://totp/SurPass:ana%40example.com?secret=GEZDGNBV&issuer=SurPass&digits=6&period=30');
  });
});
