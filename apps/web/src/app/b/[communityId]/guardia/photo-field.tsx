'use client';

import { useEffect, useRef, useState } from 'react';

/** Lado mayor de la foto guardada. Alcanza para reconocer una cara y pesa unas decenas de KB. */
const MAX_SIDE = 640;

function toJpeg(source: CanvasImageSource, width: number, height: number): string {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}

/**
 * Foto de quien ingresa. Con cámara disponible se saca en el momento; si el navegador no la
 * ofrece (pasa cuando el panel se abre sin HTTPS desde otra computadora), se elige un archivo,
 * que en un teléfono abre la cámara.
 */
export function PhotoField({ value, onChange }: { value: string | null; onChange: (photo: string | null) => void }) {
  const [hasCamera, setHasCamera] = useState(false);
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setHasCamera(Boolean(navigator.mediaDevices?.getUserMedia));
    return () => stream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  const stop = () => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setLive(false);
    setReady(false);
  };

  async function start() {
    setError(null);
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      setLive(true);
    } catch {
      setHasCamera(false);
      setError('No se pudo usar la cámara. Elegí una foto guardada.');
    }
  }

  // El video existe recién después de dibujar con `live` en verdadero.
  useEffect(() => {
    if (live && video.current && stream.current) {
      video.current.srcObject = stream.current;
      void video.current.play().catch(() => undefined);
    }
  }, [live]);

  function capture() {
    const el = video.current;
    if (!el || el.videoWidth === 0) return;
    onChange(toJpeg(el, el.videoWidth, el.videoHeight));
    stop();
  }

  async function pick(picked: File | undefined) {
    if (!picked) return;
    setError(null);
    try {
      const bitmap = await createImageBitmap(picked);
      onChange(toJpeg(bitmap, bitmap.width, bitmap.height));
      bitmap.close();
    } catch {
      setError('Ese archivo no es una imagen que se pueda usar.');
    }
    if (file.current) file.current.value = '';
  }

  return (
    <div className="foto">
      <span className="foto-titulo">Foto</span>
      {value ? (
        <div className="foto-fila">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="Foto tomada en el puesto" className="foto-vista" />
          <button type="button" className="boton chico secundario" onClick={() => onChange(null)}>
            Quitar la foto
          </button>
        </div>
      ) : live ? (
        <div className="foto-fila">
          <video ref={video} className="foto-vista" muted playsInline onLoadedData={() => setReady(true)} />
          <button type="button" className="boton chico" onClick={capture} disabled={!ready}>
            Capturar
          </button>
          <button type="button" className="boton chico secundario" onClick={stop}>
            Cancelar
          </button>
        </div>
      ) : (
        <div className="foto-fila">
          {hasCamera ? (
            <button type="button" className="boton chico secundario" onClick={start}>
              Sacar foto
            </button>
          ) : (
            <button type="button" className="boton chico secundario" onClick={() => file.current?.click()}>
              Elegir foto
            </button>
          )}
          <span className="apagado">Opcional</span>
        </div>
      )}
      <input
        ref={file}
        type="file"
        accept="image/*"
        capture="environment"
        className="solo-lectores"
        aria-label="Archivo de la foto"
        tabIndex={-1}
        onChange={(event) => void pick(event.target.files?.[0])}
      />
      {error && (
        <p className="aviso error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
