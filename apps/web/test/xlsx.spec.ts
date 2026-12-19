import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { XLSX_UNREADABLE, xlsxToCsv } from '../src/lib/xlsx';

/**
 * Planillas de Excel para el padrón: el panel lee la primera hoja del .xlsx y la pasa a CSV con
 * `;`, el mismo formato que ya recibe la API. Las planillas de prueba las guardaron de verdad
 * openpyxl (como Python) y LibreOffice, con fechas, números y acentos.
 */
const fixture = (name: string) => {
  const bytes = readFileSync(join(__dirname, 'fixtures', name));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

describe('planillas de Excel del padrón', () => {
  test('lee la primera hoja con números enteros, celdas vacías y fechas como en Argentina', async () => {
    const csv = await xlsxToCsv(fixture('padron-openpyxl.xlsx'));
    expect(csv.split('\r\n')).toEqual([
      'uf;manzana;nombre;documento;vinculo;telefono;email;desde;hasta;patente',
      '12;Manzana 4;Ana Pérez;30123456;propietario;1155550000;ana@example.com;;;AB123CD',
      '12;Manzana 4;"Beto ""el Tano"" Pérez; hijo";31222333;conviviente;;;;;',
      '15;Manzana 4;Carla Ruiz;28999888;inquilino;;;01/03/2026;28/02/2027;',
    ]);
  });

  test('lee los textos compartidos y los caracteres especiales de LibreOffice', async () => {
    const csv = await xlsxToCsv(fixture('padron-libreoffice.xlsx'));
    expect(csv.split('\r\n')).toEqual([
      'uf;nombre;documento;vinculo;desde',
      '7;Ñata & Cía <SRL>;27000111;propietario;',
      '8;José Ñandú;27000222;inquilino;01/03/2026',
    ]);
  });

  test('un archivo que no es .xlsx, como el .xls viejo, se rechaza diciendo qué hacer', async () => {
    const oldXls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]).buffer;
    await expect(xlsxToCsv(oldXls)).rejects.toThrow(XLSX_UNREADABLE);
    await expect(xlsxToCsv(new TextEncoder().encode('uf;nombre\n1;Ana').buffer)).rejects.toThrow(XLSX_UNREADABLE);
  });

  test('una planilla que se infla demasiado al abrirla no se lee', async () => {
    await expect(xlsxToCsv(fixture('padron-openpyxl.xlsx'), { maxBytes: 1_000 })).rejects.toThrow(
      'La planilla es demasiado grande',
    );
  });
});
