import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="contenido">
      <h1>Esta página no existe o no tenés acceso</h1>
      <p style={{ marginTop: '0.75rem' }}>
        Puede que el enlace esté mal escrito o que tu rol no incluya esta sección. <Link href="/">Volver al inicio</Link>
      </p>
    </main>
  );
}
