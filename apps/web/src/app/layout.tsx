import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'SurPass', template: '%s · SurPass' },
  description: 'Control de acceso para barrios privados, countries y clubes.',
  robots: { index: false, follow: false },
  // Instalado en la pantalla de inicio de un iPhone, se llama SurPass y abre sin la barra del navegador.
  appleWebApp: { capable: true, title: 'SurPass', statusBarStyle: 'black' },
};

// Cada página se arma al pedirla, también la de «no existe»: así sus scripts llevan el número de un
// solo uso de la política de contenido (`src/proxy.ts`).
export const dynamic = 'force-dynamic';

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#000000' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-AR">
      <body>{children}</body>
    </html>
  );
}
