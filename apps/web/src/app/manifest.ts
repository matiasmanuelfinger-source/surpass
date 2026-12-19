import type { MetadataRoute } from 'next';

/**
 * Lo que el teléfono necesita para instalar el panel en la pantalla de inicio: se abre a pantalla
 * completa, sin la barra del navegador, como una aplicación más.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'SurPass',
    short_name: 'SurPass',
    description: 'Control de acceso para barrios privados, countries y clubes.',
    lang: 'es-AR',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#000000',
    theme_color: '#000000',
    icons: [
      { src: '/iconos/icono-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/iconos/icono-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/iconos/icono-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
