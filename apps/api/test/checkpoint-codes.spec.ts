import { CheckpointCodes } from '../src/patrols/checkpoint-codes';

/**
 * Código de un punto de control: va impreso en el punto (como QR y como texto) y el guardia lo
 * marca al pasar. Sale de una clave del servidor, así que no se adivina sabiendo el punto, y no
 * hace falta guardarlo en la base. Solo mayúsculas y números, porque un lector configurado como
 * teclado cambia los símbolos según el idioma del teclado.
 */
describe('códigos de los puntos de control', () => {
  const codes = new CheckpointCodes('un secreto de prueba');
  const POINT = '6f1c2d4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

  test('es PC más ocho letras o números, y siempre el mismo para el mismo punto', () => {
    const code = codes.code(POINT, 1);
    expect(code).toMatch(/^PC[A-Z2-7]{8}$/);
    expect(codes.code(POINT, 1)).toBe(code);
  });

  test('cambiar el código del punto da otro, y otro servidor también', () => {
    expect(codes.code(POINT, 2)).not.toBe(codes.code(POINT, 1));
    expect(new CheckpointCodes('otro secreto').code(POINT, 1)).not.toBe(codes.code(POINT, 1));
    expect(codes.code('6f1c2d4e-1a2b-4c3d-8e9f-0a1b2c3d4e60', 1)).not.toBe(codes.code(POINT, 1));
  });

  test('acepta el código escrito a mano, con espacios, guiones o en minúsculas', () => {
    expect(CheckpointCodes.normalize(' pc k7qm-2xpa ')).toBe('PCK7QM2XPA');
    expect(CheckpointCodes.normalize('PCK7QM2XPA')).toBe('PCK7QM2XPA');
  });

  test('lo que no tiene forma de código no se busca', () => {
    expect(CheckpointCodes.normalize('')).toBeNull();
    expect(CheckpointCodes.normalize('PCK7QM2XP')).toBeNull();
    expect(CheckpointCodes.normalize('AB K7QM 2XPA')).toBeNull();
    expect(CheckpointCodes.normalize('PCK7QM2XP1')).toBeNull();
  });
});
