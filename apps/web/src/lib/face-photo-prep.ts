'use client';

import { FACE_HEIGHT, FACE_WIDTH, Rect, measure, photoProblems, portraitCrop, toGray } from './face-check';

/** Tope que aceptan los terminales faciales (y la API). */
const MAX_BYTES = 200_000;

const dataUrlBytes = (dataUrl: string) => Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);

interface DetectedFace {
  boundingBox: DOMRectReadOnly;
}
interface FaceDetectorLike {
  detect(image: CanvasImageSource): Promise<DetectedFace[]>;
}
type FaceDetectorClass = new (options: { maxDetectedFaces: number; fastMode: boolean }) => FaceDetectorLike;

/**
 * Las caras que encuentra el navegador, si sabe buscarlas (Chrome en Android y en Mac, por
 * ejemplo). Si no sabe o falla, nulo: se revisa el resto igual.
 */
async function detectFaces(canvas: HTMLCanvasElement): Promise<Rect[] | null> {
  const Detector = (globalThis as unknown as { FaceDetector?: FaceDetectorClass }).FaceDetector;
  if (!Detector) return null;
  try {
    const found = await new Detector({ maxDetectedFaces: 3, fastMode: true }).detect(canvas);
    return found.map((f) => ({
      x: f.boundingBox.x,
      y: f.boundingBox.y,
      width: f.boundingBox.width,
      height: f.boundingBox.height,
    }));
  } catch {
    return null;
  }
}

export interface PreparedPhoto {
  dataUrl: string;
  /** Lo que le falta para servirle a un facial; vacío si sirve. */
  problems: string[];
}

/**
 * Deja la foto como la quiere un facial: recortada vertical 3 por 4, de 480 por 640, en JPEG de
 * hasta 200 KB. Y dice si tiene algo que impida que el facial la lea bien.
 */
export async function prepareFacePhoto(file: Blob): Promise<PreparedPhoto> {
  const bitmap = await createImageBitmap(file);
  const source = { width: bitmap.width, height: bitmap.height };
  const crop = portraitCrop(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = FACE_WIDTH;
  canvas.height = FACE_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Sin canvas');
  context.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, FACE_WIDTH, FACE_HEIGHT);
  bitmap.close();
  const pixels = context.getImageData(0, 0, FACE_WIDTH, FACE_HEIGHT).data;
  const metrics = measure(toGray(pixels), FACE_WIDTH, FACE_HEIGHT);
  const faces = await detectFaces(canvas);
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrlBytes(dataUrl) <= MAX_BYTES) return { dataUrl, problems: photoProblems(source, metrics, faces) };
  }
  throw new Error('La foto pesa demasiado aun achicada.');
}
