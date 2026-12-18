import { CredentialCodes } from '../src/authorizations/credential-codes';

const SECRET = 'un-secreto-de-prueba-de-mas-de-32-caracteres';
const credential = {
  credentialId: '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b',
  communityId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
};

describe('código QR de una credencial', () => {
  const codes = new CredentialCodes(SECRET);
  const expiresAt = new Date('2027-03-11T06:00:00Z');
  const text = codes.qrText({ ...credential, expiresAt });

  test('se lee de vuelta con la credencial, el barrio y el vencimiento', () => {
    expect(codes.readQr(text)).toEqual({ ...credential, expiresAt });
  });

  test('una credencial sin vencimiento se lee sin vencimiento', () => {
    expect(codes.readQr(codes.qrText({ ...credential, expiresAt: null }))).toEqual({ ...credential, expiresAt: null });
  });

  test('usa solo mayúsculas y números, que un lector con teclado en español no altera', () => {
    expect(text).toMatch(/^SP1[A-Z2-7]+$/);
    expect(text.length).toBeLessThanOrEqual(170);
  });

  test('se lee igual si el lector lo manda en minúsculas o con espacios alrededor', () => {
    expect(codes.readQr(`  ${text.toLowerCase()}\n`)).toEqual({ ...credential, expiresAt });
  });

  test('un código con un solo carácter cambiado no vale', () => {
    for (const position of [3, 10, 40, 80, text.length - 1]) {
      const swapped = text[position] === 'A' ? 'B' : 'A';
      const tampered = text.slice(0, position) + swapped + text.slice(position + 1);
      expect(codes.readQr(tampered)).toBeNull();
    }
  });

  test('un código firmado con otro secreto no vale', () => {
    const other = new CredentialCodes('otro-secreto-distinto-de-mas-de-32-caracteres');
    expect(codes.readQr(other.qrText({ ...credential, expiresAt }))).toBeNull();
  });

  test.each([
    ['un texto cualquiera', 'Juan Pérez'],
    ['la lectura de un DNI', '00123456789@GOMEZ@ANA MARIA@F@27123456@B@10/05/1980@01/02/2020@200'],
    ['un código cortado', 'SP1' + 'ABCDEFGH'.repeat(10)],
    ['el prefijo solo', 'SP1'],
    ['un texto vacío', ''],
  ])('%s no es un código', (_caso, value) => {
    expect(codes.readQr(value)).toBeNull();
  });

  test('distingue lo que parece un código de lo que no, antes de verificar la firma', () => {
    expect(CredentialCodes.looksLikeQr(text)).toBe(true);
    expect(CredentialCodes.looksLikeQr(text.toLowerCase())).toBe(true);
    // Una lectura cortada sigue pareciendo un código, así el guardia ve "código inválido".
    expect(CredentialCodes.looksLikeQr(text.slice(0, 90))).toBe(true);
    expect(CredentialCodes.looksLikeQr('SPINETTA')).toBe(false);
    // Una patente que empieza con SP1 no es un código.
    expect(CredentialCodes.looksLikeQr('SP123AB')).toBe(false);
    expect(CredentialCodes.looksLikeQr('27123456')).toBe(false);
  });
});

describe('enlace de una invitación', () => {
  const codes = new CredentialCodes(SECRET);
  const token = codes.linkToken(credential);

  test('se lee de vuelta con la credencial y el barrio', () => {
    expect(codes.readLinkToken(token)).toEqual(credential);
  });

  test('entra en una dirección web sin escapar y es corto', () => {
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token.length).toBeLessThanOrEqual(64);
  });

  test('es siempre el mismo para la misma credencial, así el residente puede volver a compartirlo', () => {
    expect(codes.linkToken(credential)).toBe(token);
  });

  test('con un carácter cambiado no vale', () => {
    for (const position of [0, 20, token.length - 1]) {
      const swapped = token[position] === 'A' ? 'B' : 'A';
      expect(codes.readLinkToken(token.slice(0, position) + swapped + token.slice(position + 1))).toBeNull();
    }
  });

  test('armado con otro secreto no vale', () => {
    const other = new CredentialCodes('otro-secreto-distinto-de-mas-de-32-caracteres');
    expect(codes.readLinkToken(other.linkToken(credential))).toBeNull();
  });

  test.each([[''], ['abc'], ['../../etc/passwd'], ['a'.repeat(300)]])('%p no es un enlace', (value) => {
    expect(codes.readLinkToken(value)).toBeNull();
  });

  test('conocer el identificador de la credencial no alcanza para armar el enlace', () => {
    const ids = Buffer.concat(
      [credential.communityId, credential.credentialId].map((id) => Buffer.from(id.replace(/-/g, ''), 'hex')),
    );
    const forged = Buffer.concat([ids, Buffer.alloc(12)]).toString('base64url');
    expect(codes.readLinkToken(forged)).toBeNull();
  });
});
