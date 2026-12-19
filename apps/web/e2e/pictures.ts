import { deflateSync } from 'node:zlib';

/** Fotos de prueba armadas a mano como PNG, para no depender de archivos. */
type Tone = [number, number, number];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

function png(width: number, height: number, toneAt: (x: number, y: number) => Tone): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) raw.set(toneAt(x, y), row + 1 + x * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Una silueta sobre fondo gris: la foto de una visita. */
export function portrait(width = 320, height = 240): Buffer {
  return png(width, height, (x, y) => {
    const head = (x - width / 2) ** 2 + (y - height * 0.38) ** 2 < (height * 0.2) ** 2;
    const shoulders = ((x - width / 2) / (width * 0.3)) ** 2 + ((y - height * 1.05) / (height * 0.42)) ** 2 < 1;
    return head || shoulders ? [58, 58, 58] : [196, 190, 178];
  });
}

/** Una barrera a rayas caída sobre la calle: la foto de una novedad del puesto. */
export function barrier(width = 320, height = 240): Buffer {
  return png(width, height, (x, y) => {
    const armTop = height * 0.5 + (x - width * 0.2) * 0.22;
    const arm = x > width * 0.2 && y > armTop && y < armTop + height * 0.07;
    const post = x > width * 0.14 && x < width * 0.22 && y > height * 0.35 && y < height * 0.8;
    if (arm) return Math.floor((x - width * 0.2) / (width * 0.09)) % 2 === 0 ? [198, 52, 44] : [240, 240, 236];
    if (post) return [58, 58, 58];
    return y > height * 0.62 ? [112, 112, 108] : [176, 196, 208];
  });
}

/**
 * Una cara de frente para los faciales: óvalo de piel con ojos, cejas y boca sobre un fondo con
 * trama, con luz pareja y bordes marcados, como una foto nítida.
 */
export function face(width = 480, height = 640): Buffer {
  return png(width, height, (x, y) => {
    const cx = width / 2;
    const dx = (x - cx) / (width * 0.27);
    const dy = (y - height * 0.45) / (height * 0.27);
    if (dx * dx + dy * dy < 1) {
      const eye = [cx - width * 0.1, cx + width * 0.1].some(
        (ex) => (x - ex) ** 2 + (y - height * 0.4) ** 2 < (width * 0.035) ** 2,
      );
      const brow = Math.abs(y - height * 0.35) < height * 0.01 && Math.abs(Math.abs(x - cx) - width * 0.1) < width * 0.06;
      const mouth = Math.abs(y - height * 0.56) < height * 0.012 && Math.abs(x - cx) < width * 0.09;
      if (eye || brow || mouth) return [40, 30, 28];
      return (Math.floor(x / 3) + Math.floor(y / 3)) % 2 === 0 ? [214, 168, 140] : [190, 146, 120];
    }
    return (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? [120, 128, 140] : [168, 176, 186];
  });
}

/** Una foto casi negra: la que sale con la lente tapada o sin luz. */
export function dark(width = 480, height = 640): Buffer {
  return png(width, height, (x, y) => ((x + y) % 7 === 0 ? [30, 30, 30] : [12, 12, 14]));
}
