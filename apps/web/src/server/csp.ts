import { randomBytes } from 'node:crypto';

/** Número de un solo uso para los scripts de una página: 16 bytes al azar, en base64. */
export function newNonce(): string {
  return randomBytes(16).toString('base64');
}

/**
 * Política de contenido estricta del panel: solo corren los scripts del propio panel que llevan el
 * número de esa página (y los que ellos cargan). No hay scripts de otros sitios ni se puede
 * incrustar el panel en otro. Los estilos en línea se permiten: React los usa y no ejecutan código.
 * No fuerza HTTPS porque la PC de pruebas anda sin certificado dentro de la red; en el servidor ya
 * lo exige Caddy.
 */
export function contentSecurityPolicy(nonce: string, development: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
