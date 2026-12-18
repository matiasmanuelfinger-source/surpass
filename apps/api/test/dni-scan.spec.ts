import { parseDniScan } from '../src/guard/dni-scan';

describe('lectura del código de barras del DNI', () => {
  test('lee un DNI tarjeta: nombre, apellido, número y fecha de nacimiento', () => {
    expect(parseDniScan('00123456789@PEREZ@JUAN CARLOS@M@30111222@B@22/11/1984@12/03/2018@204')).toEqual({
      fullName: 'Juan Carlos Perez',
      documentNumber: '30111222',
      birthDate: '1984-11-22',
    });
  });

  test('lee un DNI tarjeta sin el último campo', () => {
    expect(parseDniScan('00123456789@GOMEZ@ANA@F@28999888@A@01/02/1981@12/03/2015')).toEqual({
      fullName: 'Ana Gomez',
      documentNumber: '28999888',
      birthDate: '1981-02-01',
    });
  });

  test('lee el formato anterior, que empieza con el número de documento', () => {
    const scan =
      '@30111222    @A@1@PEREZ@JUAN CARLOS@ARGENTINA@22/11/1984@M@12/03/2011@00012345678@7055 @12/03/2026@264@0@ILR:2.01 C:110613.02 (No Cap.)@UNIDAD #20 || S/N: 0040>2008>>0010';
    expect(parseDniScan(scan)).toEqual({
      fullName: 'Juan Carlos Perez',
      documentNumber: '30111222',
      birthDate: '1984-11-22',
    });
  });

  test('entiende la lectura de un lector configurado para otro teclado: comillas por arrobas y guiones por barras', () => {
    expect(parseDniScan('00123456789"PEREZ"JUAN CARLOS"M"30111222"B"22-11-1984"12-03-2018"204')).toEqual({
      fullName: 'Juan Carlos Perez',
      documentNumber: '30111222',
      birthDate: '1984-11-22',
    });
  });

  test('respeta apellidos compuestos y con partículas', () => {
    expect(parseDniScan('00123456789@DE LA FUENTE@MARIA JOSE@F@30111222@B@22/11/1984@12/03/2018@204')?.fullName).toBe(
      'Maria Jose De La Fuente',
    );
  });

  test('tolera espacios y saltos de línea alrededor de la lectura', () => {
    expect(parseDniScan('  00123456789@PEREZ@JUAN@M@30111222@B@22/11/1984@12/03/2018@204\r\n')?.documentNumber).toBe(
      '30111222',
    );
  });

  test('si la fecha de nacimiento no se entiende, igual devuelve nombre y documento', () => {
    expect(parseDniScan('00123456789@PEREZ@JUAN@M@30111222@B@99/99/1984@12/03/2018@204')).toEqual({
      fullName: 'Juan Perez',
      documentNumber: '30111222',
      birthDate: null,
    });
  });

  test.each([
    ['un nombre', 'Juan Perez'],
    ['un número de documento', '30111222'],
    ['una patente', 'AB123CD'],
    ['un correo', 'juan@example.com'],
    ['texto vacío', ''],
    ['campos de más o de menos', 'a@b@c@d@e'],
    ['un documento que no es un número válido', '00123456789@PEREZ@JUAN@M@??@B@22/11/1984@12/03/2018@204'],
    ['un nombre vacío', '00123456789@ @ @M@30111222@B@22/11/1984@12/03/2018@204'],
  ])('no toma por DNI %s', (_what, text) => {
    expect(parseDniScan(text)).toBeNull();
  });
});
