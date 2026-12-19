'use client';

export function PrintButton() {
  return (
    <button type="button" className="boton" onClick={() => window.print()}>
      Imprimir
    </button>
  );
}
