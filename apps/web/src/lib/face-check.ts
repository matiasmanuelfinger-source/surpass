/**
 * Revisión de una foto para los terminales faciales, en el navegador y antes de mandarla. El
 * facial necesita una cara de frente, con buena luz, nítida y sola en la foto. La API vuelve a
 * mirar el formato, el peso y el tamaño; esto ataja lo demás para que la persona saque otra en el
 * momento, en lugar de enterarse cuando el facial no la reconoce.
 */

/** Tamaño de la foto que se guarda: vertical, 3 por 4, como la de un documento. */
export const FACE_WIDTH = 480;
export const FACE_HEIGHT = 640;
/** Lado más corto mínimo de la foto original (la API pide 320 después de achicar). */
export const MIN_SOURCE_SIDE = 320;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Recorte vertical 3:4 centrado de una foto de `width` por `height`. Una foto apaisada pierde los
 * costados; una muy alargada, un poco de arriba y de abajo. Así todas quedan con el mismo encuadre.
 */
export function portraitCrop(width: number, height: number): Rect {
  const ratio = FACE_WIDTH / FACE_HEIGHT;
  if (width / height > ratio) {
    const w = Math.round(height * ratio);
    return { x: Math.round((width - w) / 2), y: 0, width: w, height };
  }
  const h = Math.round(width / ratio);
  return { x: 0, y: Math.round((height - h) / 2), width, height: h };
}

export interface PhotoMetrics {
  /** Brillo medio, de 0 (negro) a 255 (blanco). */
  brightness: number;
  /** Desvío del brillo: bajo es una foto lavada o pareja, sin rasgos. */
  contrast: number;
  /** Variación de los bordes (laplaciano): baja es una foto movida o fuera de foco. */
  sharpness: number;
}

/** Brillo, contraste y nitidez de una imagen en grises (un byte por píxel, fila por fila). */
export function measure(gray: Uint8Array | Uint8ClampedArray, width: number, height: number): PhotoMetrics {
  const n = width * height;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += gray[i];
  const brightness = sum / n;
  let dev = 0;
  for (let i = 0; i < n; i++) dev += (gray[i] - brightness) ** 2;
  const contrast = Math.sqrt(dev / n);
  let lapSum = 0;
  let lapSq = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      lapSum += lap;
      lapSq += lap * lap;
      count++;
    }
  }
  const mean = count ? lapSum / count : 0;
  const sharpness = count ? lapSq / count - mean * mean : 0;
  return { brightness, contrast, sharpness };
}

/** Grises de una imagen RGBA, con el peso que le da el ojo a cada color. */
export function toGray(rgba: Uint8ClampedArray): Uint8Array {
  const gray = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  }
  return gray;
}

export const LIMITS = {
  minBrightness: 60,
  maxBrightness: 210,
  minContrast: 25,
  minSharpness: 40,
  /** La cara tiene que ocupar al menos esta parte del ancho de la foto. */
  minFaceWidth: 0.25,
};

/**
 * Qué le falta a la foto para servirle a un facial, dicho para quien la sacó. Vacío si sirve.
 * `faces` son las caras que encontró el navegador, si sabe buscarlas (en la foto ya recortada).
 */
export function photoProblems(
  source: { width: number; height: number },
  metrics: PhotoMetrics,
  faces: Rect[] | null,
): string[] {
  const problems: string[] = [];
  if (Math.min(source.width, source.height) < MIN_SOURCE_SIDE) {
    problems.push('La foto es muy chica. Sacala con la cámara del teléfono o elegí una de mejor calidad.');
  }
  if (metrics.brightness < LIMITS.minBrightness) {
    problems.push('Está muy oscura. Ponete de frente a una ventana o a una luz.');
  } else if (metrics.brightness > LIMITS.maxBrightness) {
    problems.push('Está muy clara o con mucho reflejo. Evitá la luz directa del sol o del flash.');
  }
  if (metrics.contrast < LIMITS.minContrast) {
    problems.push('No se distinguen los rasgos. Probá con más luz y un fondo liso que no sea del color de la piel.');
  }
  if (metrics.sharpness < LIMITS.minSharpness) {
    problems.push('Salió movida o fuera de foco. Quedate quieto y volvé a sacarla.');
  }
  if (faces) {
    if (faces.length === 0) {
      problems.push('No se ve una cara. Mirá de frente a la cámara, sin gorra ni anteojos de sol.');
    } else if (faces.length > 1) {
      problems.push('Hay más de una cara. En la foto tenés que estar solo.');
    } else {
      const face = faces[0];
      if (face.width < FACE_WIDTH * LIMITS.minFaceWidth) {
        problems.push('La cara se ve muy lejos. Acercate hasta que ocupe buena parte de la foto.');
      }
      const centerX = face.x + face.width / 2;
      const centerY = face.y + face.height / 2;
      if (
        centerX < FACE_WIDTH * 0.25 ||
        centerX > FACE_WIDTH * 0.75 ||
        centerY < FACE_HEIGHT * 0.2 ||
        centerY > FACE_HEIGHT * 0.75
      ) {
        problems.push('La cara quedó en un costado. Centrala en la foto.');
      }
    }
  }
  return problems;
}
