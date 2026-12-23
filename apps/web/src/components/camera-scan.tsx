'use client';

import { useEffect, useRef, useState } from 'react';

/** Lo que usamos del lector de códigos del navegador (Chrome en Android, Safari reciente). */
interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorClass = new (options: { formats: string[] }) => Detector;

const detectorClass = (): DetectorClass | null =>
  typeof window !== 'undefined' && 'BarcodeDetector' in window
    ? ((window as unknown as { BarcodeDetector: DetectorClass }).BarcodeDetector ?? null)
    : null;

/**
 * Lee un QR con la cámara del teléfono y entrega el texto. Solo aparece si el navegador sabe leer
 * códigos y tiene cámara (pide HTTPS o `localhost`); si no, se sigue escribiendo o usando el lector.
 */
export function CameraScan({ label, onCode }: { label: string; onCode: (code: string) => void }) {
  const [available, setAvailable] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setAvailable(Boolean(detectorClass() && navigator.mediaDevices?.getUserMedia));
    return () => stop();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function stop() {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setLive(false);
  }

  async function start() {
    setError(null);
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      setLive(true);
    } catch {
      setError('No se pudo usar la cámara. Escribí el código.');
    }
  }

  // El video existe recién después de dibujar con `live` en verdadero: ahí se conecta y se mira
  // cuatro veces por segundo si hay un QR.
  useEffect(() => {
    const Klass = detectorClass();
    const el = video.current;
    if (!live || !el || !stream.current || !Klass) return;
    el.srcObject = stream.current;
    void el.play().catch(() => undefined);
    const detector = new Klass({ formats: ['qr_code'] });
    let busy = false;
    timer.current = window.setInterval(async () => {
      if (busy || el.readyState < 2) return;
      busy = true;
      try {
        const found = await detector.detect(el);
        const code = found.find((f) => f.rawValue.trim())?.rawValue.trim();
        if (code) {
          stop();
          onCode(code);
        }
      } catch {
        // Un cuadro que no se pudo leer: se prueba con el siguiente.
      } finally {
        busy = false;
      }
    }, 250);
    return () => {
      if (timer.current !== null) window.clearInterval(timer.current);
    };
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!available) return null;
  return (
    <div className="lector-camara">
      {live ? (
        <>
          <video ref={video} muted playsInline aria-label="Cámara apuntando al QR" />
          <button type="button" className="boton chico secundario" onClick={stop}>
            Cerrar la cámara
          </button>
        </>
      ) : (
        <button type="button" className="boton secundario" onClick={() => void start()}>
          {label}
        </button>
      )}
      {error && (
        <p className="aviso error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
