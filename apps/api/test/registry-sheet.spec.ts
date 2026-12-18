import { parseRegistrySheet } from '../src/registry/registry-sheet';

const sheet = (...lines: string[]) => lines.join('\n');

describe('planilla del padrón', () => {
  test('lee una fila completa y normaliza documento, patente y fechas', () => {
    const result = parseRegistrySheet(
      sheet(
        'Lote;Manzana;Nombre;Documento;Vínculo;Teléfono;Email;Desde;Hasta;Patente',
        ' 12 ;Manzana 4;Ana Pérez;30.123.456;Inquilina;11 5555-0000;ana@example.com;01/03/2026;28/02/2027;ab 123 cd',
      ),
    );
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        row: 2,
        lotCode: '12',
        block: 'Manzana 4',
        fullName: 'Ana Pérez',
        documentNumber: '30123456',
        kind: 'tenant',
        phone: '11 5555-0000',
        email: 'ana@example.com',
        validFrom: '2026-03-01',
        validUntil: '2027-02-28',
        plate: 'AB123CD',
      },
    ]);
  });

  test('sin vínculo indicado la persona es propietaria', () => {
    const result = parseRegistrySheet(sheet('lote,nombre', '7,Juan Gómez'));
    expect(result.rows[0]).toMatchObject({ lotCode: '7', fullName: 'Juan Gómez', kind: 'owner', documentNumber: null });
  });

  test.each([
    ['propietario', 'owner'],
    ['Propietaria', 'owner'],
    ['conviviente', 'cohabitant'],
    ['familiar', 'cohabitant'],
    ['INQUILINO', 'tenant'],
    ['empleada', 'employee'],
    ['proveedor', 'provider'],
  ])('el vínculo «%s» se interpreta como %s', (text, kind) => {
    const result = parseRegistrySheet(sheet('lote,nombre,vinculo,hasta', `7,Juan Gómez,${text},31/12/2027`));
    expect(result.errors).toEqual([]);
    expect(result.rows[0].kind).toBe(kind);
  });

  test('acepta nombres alternativos de columnas', () => {
    const result = parseRegistrySheet(
      sheet('UF;Apellido y nombre;DNI;Tipo;Celular;Mail;Dominio', '15;Gómez Juan;28111222;propietario;1144445555;j@example.com;AAA111'),
    );
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      lotCode: '15',
      fullName: 'Gómez Juan',
      documentNumber: '28111222',
      phone: '1144445555',
      email: 'j@example.com',
      plate: 'AAA111',
    });
  });

  test('una fila puede definir solo el lote', () => {
    const result = parseRegistrySheet(sheet('lote;manzana;nombre', '20;B;'));
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([expect.objectContaining({ lotCode: '20', block: 'B', fullName: null, plate: null })]);
  });

  test('acepta fechas con formato AAAA-MM-DD', () => {
    const result = parseRegistrySheet(sheet('lote,nombre,vinculo,hasta', '7,Juan Gómez,inquilino,2027-06-30'));
    expect(result.rows[0].validUntil).toBe('2027-06-30');
  });

  test('saltea las filas vacías sin correr la numeración', () => {
    const result = parseRegistrySheet(sheet('lote;nombre', '1;Ana', ';', '', '2;Beto'));
    expect(result.errors).toEqual([]);
    expect(result.rows.map((r) => [r.row, r.lotCode])).toEqual([
      [2, '1'],
      [5, '2'],
    ]);
  });

  test('informa las columnas que no reconoce y sigue adelante', () => {
    const result = parseRegistrySheet(sheet('lote;nombre;expensas', '1;Ana;al día'));
    expect(result.errors).toEqual([]);
    expect(result.ignoredColumns).toEqual(['expensas']);
  });

  describe('errores', () => {
    const errorsOf = (...lines: string[]) => parseRegistrySheet(sheet(...lines)).errors;

    test('una planilla vacía', () => {
      expect(errorsOf('')).toEqual([{ row: 1, field: 'planilla', message: 'La planilla está vacía' }]);
    });

    test('falta la columna del lote', () => {
      expect(errorsOf('nombre;documento', 'Ana;30123456')).toEqual([
        { row: 1, field: 'lote', message: 'Falta la columna «lote»' },
      ]);
    });

    test('solo encabezado, sin filas', () => {
      expect(errorsOf('lote;nombre')).toEqual([
        { row: 1, field: 'planilla', message: 'La planilla no tiene filas con datos' },
      ]);
    });

    test('una fila sin lote', () => {
      expect(errorsOf('lote;nombre', ';Ana')).toEqual([{ row: 2, field: 'lote', message: 'Falta el lote' }]);
    });

    test('documento sin nombre', () => {
      expect(errorsOf('lote;nombre;documento', '1;;30123456')).toEqual([
        { row: 2, field: 'nombre', message: 'Falta el nombre de la persona' },
      ]);
    });

    test('documento inválido', () => {
      expect(errorsOf('lote;nombre;documento', '1;Ana;12')).toEqual([
        { row: 2, field: 'documento', message: 'Documento inválido' },
      ]);
    });

    test('vínculo desconocido', () => {
      expect(errorsOf('lote;nombre;vinculo', '1;Ana;vecina')).toEqual([
        {
          row: 2,
          field: 'vinculo',
          message: 'Vínculo desconocido: usá propietario, conviviente, inquilino, empleado o proveedor',
        },
      ]);
    });

    test('inquilino sin fecha de fin', () => {
      expect(errorsOf('lote;nombre;vinculo', '1;Ana;inquilino')).toEqual([
        { row: 2, field: 'hasta', message: 'Un inquilino necesita fecha de fin del alquiler' },
      ]);
    });

    test('fecha que no existe', () => {
      expect(errorsOf('lote;nombre;vinculo;hasta', '1;Ana;inquilino;31/02/2027')).toEqual([
        { row: 2, field: 'hasta', message: 'Fecha inválida: usá DD/MM/AAAA' },
      ]);
    });

    test('fin anterior al inicio', () => {
      expect(errorsOf('lote;nombre;desde;hasta', '1;Ana;01/05/2027;01/04/2027')).toEqual([
        { row: 2, field: 'hasta', message: 'La fecha de fin no puede ser anterior a la de inicio' },
      ]);
    });

    test('correo inválido', () => {
      expect(errorsOf('lote;nombre;email', '1;Ana;ana-arroba')).toEqual([
        { row: 2, field: 'email', message: 'Correo inválido' },
      ]);
    });

    test('patente inválida', () => {
      expect(errorsOf('lote;patente', '1;A1')).toEqual([{ row: 2, field: 'patente', message: 'Patente inválida' }]);
    });

    test('nombre demasiado largo', () => {
      expect(errorsOf('lote;nombre', `1;${'a'.repeat(121)}`)).toEqual([
        { row: 2, field: 'nombre', message: 'Texto demasiado largo (máximo 120 caracteres)' },
      ]);
    });

    test('junta los errores de todas las filas, cada uno con su número', () => {
      const errors = errorsOf('lote;nombre;documento', '1;Ana;30123456', ';Beto;', '3;Caro;x');
      expect(errors.map((e) => [e.row, e.field])).toEqual([
        [3, 'lote'],
        [4, 'documento'],
      ]);
    });

    test('más de 5000 filas', () => {
      const lines = ['lote'];
      for (let i = 1; i <= 5001; i++) lines.push(`L${i}`);
      expect(errorsOf(...lines)).toEqual([
        { row: 1, field: 'planilla', message: 'La planilla supera el máximo de 5000 filas; dividila en partes' },
      ]);
    });
  });
});
