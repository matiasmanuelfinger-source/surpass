import { NextRequest, NextResponse } from 'next/server';
import { contentSecurityPolicy, newNonce } from './server/csp';

/**
 * Cada página sale con su política de contenido y un número de un solo uso para sus scripts. Next
 * lee la política del pedido y le pone ese número a los suyos al armar la página.
 */
export function proxy(request: NextRequest) {
  const policy = contentSecurityPolicy(newNonce(), process.env.NODE_ENV === 'development');
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Las llamadas a la API, los archivos de Next, el trabajador del panel y los íconos no son páginas.
      source: '/((?!api/|_next/static|_next/image|sw\\.js|iconos/|favicon\\.ico|manifest\\.webmanifest|apple-icon).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
