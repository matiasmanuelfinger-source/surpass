'use client';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="contenido">
      <h1>No se pudo cargar la página</h1>
      <p style={{ margin: '0.75rem 0 1rem' }}>El servidor no respondió como se esperaba. Tus datos no se modificaron.</p>
      <button type="button" className="boton" onClick={reset}>
        Reintentar
      </button>
    </main>
  );
}
