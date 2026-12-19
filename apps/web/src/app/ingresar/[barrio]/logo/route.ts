import { bffConfig } from '@/server/config';

const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** El logo del barrio para su pantalla de ingreso: lo pide a la API sin sesión. */
export async function GET(_req: Request, { params }: { params: Promise<{ barrio: string }> }) {
  const { barrio } = await params;
  if (!SLUG.test(barrio)) return new Response(null, { status: 404 });
  const res = await fetch(`${bffConfig().apiUrl}/public/brand/${barrio}/logo`, { cache: 'no-store' });
  if (!res.ok) return new Response(null, { status: res.status === 404 ? 404 : 502 });
  return new Response(res.body, {
    headers: {
      'content-type': 'image/png',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  });
}
