'use client';

import { useEffect, useRef, useState } from 'react';

const WIDTH = 480;
const HEIGHT = 160;

/**
 * Lugar para firmar con el dedo o el mouse. Entrega la firma como JPEG (data URL) sobre fondo
 * blanco, o nulo si no hay trazo. Pesa poco: la API acepta hasta 100 KB.
 */
export function SignaturePad({ label, onChange }: { label: string; onChange: (signature: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [signed, setSigned] = useState(false);

  useEffect(() => clear(), []); // eslint-disable-line react-hooks/exhaustive-deps

  function context() {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return null;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111';
    return ctx;
  }

  function clear() {
    const ctx = context();
    if (!ctx) return;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    setSigned(false);
    onChange(null);
  }

  /** La posición del puntero en la escala del lienzo, aunque se vea más chico en el teléfono. */
  function point(event: React.PointerEvent<HTMLCanvasElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * WIDTH,
      y: ((event.clientY - box.top) / box.height) * HEIGHT,
    };
  }

  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    const ctx = context();
    if (!ctx) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drawing.current = true;
    const { x, y } = point(event);
    ctx.beginPath();
    ctx.moveTo(x, y);
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const ctx = context();
    if (!ctx) return;
    const { x, y } = point(event);
    ctx.lineTo(x, y);
    ctx.stroke();
  }

  function end() {
    if (!drawing.current) return;
    drawing.current = false;
    setSigned(true);
    onChange(canvas.current?.toDataURL('image/jpeg', 0.8) ?? null);
  }

  return (
    <div className="campo firma">
      <span>{label}</span>
      <canvas
        ref={canvas}
        width={WIDTH}
        height={HEIGHT}
        role="img"
        aria-label={signed ? 'Firma dibujada' : 'Espacio para firmar'}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
      />
      {signed && (
        <button type="button" className="boton chico secundario" onClick={clear}>
          Borrar la firma
        </button>
      )}
    </div>
  );
}
