import { FACE_HEIGHT, FACE_WIDTH, measure, photoProblems, portraitCrop, toGray } from '../src/lib/face-check';

/** Imagen en grises armada con una función por píxel. */
function image(width: number, height: number, at: (x: number, y: number) => number) {
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) gray[y * width + x] = at(x, y);
  return gray;
}
const W = 120;
const H = 160;
/** Algo parecido a una foto bien sacada: tonos medios con bordes marcados. */
const good = image(W, H, (x, y) => (Math.floor(x / 6) + Math.floor(y / 6)) % 2 === 0 ? 70 : 180);
const SOURCE = { width: 1200, height: 1600 };
const centered = [{ x: 140, y: 180, width: 200, height: 240 }];

describe('revisión de la foto para los faciales', () => {
  test('el recorte deja una foto vertical 3 por 4 centrada', () => {
    expect(portraitCrop(1600, 1200)).toEqual({ x: 350, y: 0, width: 900, height: 1200 });
    expect(portraitCrop(900, 1600)).toEqual({ x: 0, y: 200, width: 900, height: 1200 });
    expect(portraitCrop(FACE_WIDTH, FACE_HEIGHT)).toEqual({ x: 0, y: 0, width: FACE_WIDTH, height: FACE_HEIGHT });
  });

  test('una foto bien sacada, con una cara centrada, no tiene problemas', () => {
    expect(photoProblems(SOURCE, measure(good, W, H), centered)).toEqual([]);
  });

  test('si el navegador no sabe buscar caras, se revisan solo la luz y la nitidez', () => {
    expect(photoProblems(SOURCE, measure(good, W, H), null)).toEqual([]);
  });

  test.each([
    ['oscura', image(W, H, (x) => (x % 4 < 2 ? 10 : 60)), /oscura/],
    ['quemada', image(W, H, (x) => (x % 4 < 2 ? 200 : 255)), /clara/],
    ['pareja, sin rasgos', image(W, H, () => 128), /rasgos/],
    ['movida', image(W, H, (x) => 60 + x), /movida/],
  ])('avisa si está %s', (_name, gray, message) => {
    const problems = photoProblems(SOURCE, measure(gray, W, H), centered);
    expect(problems.join(' ')).toMatch(message);
  });

  test('avisa si es muy chica', () => {
    expect(photoProblems({ width: 240, height: 320 }, measure(good, W, H), centered).join(' ')).toMatch(/chica/);
  });

  test.each([
    ['no hay cara', [], /No se ve una cara/],
    ['hay dos caras', [centered[0], { x: 10, y: 10, width: 150, height: 150 }], /más de una cara/],
    ['la cara está lejos', [{ x: 220, y: 280, width: 60, height: 70 }], /lejos/],
    ['la cara está en un costado', [{ x: 0, y: 200, width: 150, height: 180 }], /costado/],
  ])('avisa si %s', (_name, faces, message) => {
    expect(photoProblems(SOURCE, measure(good, W, H), faces).join(' ')).toMatch(message);
  });

  test('los grises pesan cada color como lo ve el ojo', () => {
    expect(Array.from(toGray(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 255, 255])))).toEqual([
      76, 150, 255,
    ]);
  });
});
