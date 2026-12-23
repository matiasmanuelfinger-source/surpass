/**
 * Lado servidor del panel: guarda la sesión y reenvía los pedidos a la API.
 *
 * El token de la API vive en una cookie HttpOnly, así el código de la página nunca lo ve. Como
 * esa cookie viaja sola, todo pedido que cambia algo debe venir del propio panel: se compara el
 * encabezado Origin con el Host, y lo que viene de otro sitio se rechaza antes de tocar la API.
 * Las lecturas que el navegador marca como pedidas desde otro sitio (Sec-Fetch-Site) también.
 *
 * Estas funciones reciben y devuelven Request/Response estándar para poder probarlas sin Next.
 */

export const SESSION_COOKIE = 'surpass_session';
/** El paso entre la contraseña y el código del doble factor. Dura lo mismo que en la API. */
export const SECOND_FACTOR_COOKIE = 'surpass_second_factor';
const SECOND_FACTOR_MAX_AGE_SECONDS = 5 * 60;
/** Igual que la vida del token que emite la API: 12 horas. */
const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;
/** Únicos comienzos de ruta de la API que el panel puede alcanzar con la sesión. */
const PROXY_ROOTS = ['communities', 'organizations', 'me', 'platform'];

export interface BffConfig {
  /** Dirección interna de la API, sin barra final. */
  apiUrl: string;
  /** En producción la cookie se marca Secure. */
  secureCookies: boolean;
  fetch?: typeof fetch;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const forbidden = () => json(403, { message: 'Pedido rechazado: no viene del panel.' });
const unreachable = () => json(502, { message: 'No se pudo conectar con el servidor. Probá de nuevo en un momento.' });

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function cookieOf(name: string, value: string, maxAge: number, config: BffConfig): string {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (config.secureCookies) parts.push('Secure');
  return parts.join('; ');
}

function sessionCookie(token: string, maxAge: number, config: BffConfig): string {
  return cookieOf(SESSION_COOKIE, token, maxAge, config);
}

function readCookie(cookieHeader: string | null, cookieName: string): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === cookieName && value.join('=') !== '') return value.join('=');
  }
  return null;
}

export function readSessionToken(cookieHeader: string | null): string | null {
  return readCookie(cookieHeader, SESSION_COOKIE);
}

async function readJsonBody(req: Request): Promise<{ ok: true; text: string } | { ok: false }> {
  const text = await req.text();
  try {
    JSON.parse(text);
    return { ok: true, text };
  } catch {
    return { ok: false };
  }
}

/**
 * Dirección de red de quien pide. En el servidor la escribe el proxy de adelante (Caddy), que
 * pisa lo que mande el navegador; la API la mira solo si sabe que hay ese proxy (TRUST_CLIENT_IP).
 */
const CLIENT_IP_HEADER = 'x-surpass-client-ip';

/** Reenvía a una ruta pública de la API (ingreso o activación) y devuelve su respuesta tal cual. */
async function forwardPublic(req: Request, apiPath: string, config: BffConfig): Promise<Response | { status: number; body: unknown }> {
  if (!isSameOrigin(req)) return forbidden();
  const body = await readJsonBody(req);
  if (!body.ok) return json(400, { message: 'Datos inválidos' });
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const clientIp = req.headers.get(CLIENT_IP_HEADER);
  if (clientIp) headers[CLIENT_IP_HEADER] = clientIp;
  try {
    const res = await (config.fetch ?? fetch)(`${config.apiUrl}${apiPath}`, {
      method: 'POST',
      headers,
      body: body.text,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return unreachable();
  }
}

export async function handleLogin(req: Request, config: BffConfig): Promise<Response> {
  const result = await forwardPublic(req, '/auth/login', config);
  if (result instanceof Response) return result;
  // Con doble factor la contraseña sola no abre sesión: el paso firmado queda en una cookie aparte
  // (la página no lo ve) hasta que llegue el código.
  const { secondFactor, challenge } = result.body as { secondFactor?: unknown; challenge?: unknown };
  if (result.status === 200 && secondFactor === true && typeof challenge === 'string') {
    return json(200, { secondFactor: true }, {
      'set-cookie': cookieOf(SECOND_FACTOR_COOKIE, challenge, SECOND_FACTOR_MAX_AGE_SECONDS, config),
    });
  }
  const token = (result.body as { accessToken?: unknown }).accessToken;
  if (result.status !== 200 || typeof token !== 'string') {
    return json(result.status === 200 ? 502 : result.status, result.body);
  }
  return new Response(null, {
    status: 204,
    headers: { 'set-cookie': sessionCookie(token, SESSION_MAX_AGE_SECONDS, config) },
  });
}

/**
 * Salir: le avisa a la API para que el token deje de servir y borra la cookie. La cookie se borra
 * siempre, también si la API no responde: en ese caso el token vence solo.
 */
export async function handleLogout(req: Request, config: BffConfig): Promise<Response> {
  if (!isSameOrigin(req)) return forbidden();
  const token = readSessionToken(req.headers.get('cookie'));
  if (token) {
    await (config.fetch ?? fetch)(`${config.apiUrl}/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    }).catch(() => undefined);
  }
  return new Response(null, { status: 204, headers: { 'set-cookie': sessionCookie('', 0, config) } });
}

/**
 * Cerrar la sesión en todos los dispositivos. A diferencia de Salir, la cookie se borra solo si la
 * API confirmó el cierre: si no respondió, las otras sesiones siguen abiertas y hay que avisarlo.
 */
export async function handleLogoutEverywhere(req: Request, config: BffConfig): Promise<Response> {
  if (!isSameOrigin(req)) return forbidden();
  const token = readSessionToken(req.headers.get('cookie'));
  if (!token) return json(401, { message: 'Tu sesión venció. Ingresá de nuevo.' });
  let res: Response;
  try {
    res = await (config.fetch ?? fetch)(`${config.apiUrl}/auth/logout-all`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    return unreachable();
  }
  const cleared = { 'set-cookie': sessionCookie('', 0, config) };
  if (res.status === 204) return new Response(null, { status: 204, headers: cleared });
  const body = await res.json().catch(() => ({}));
  return new Response(JSON.stringify(body), {
    status: res.status,
    headers: { 'content-type': 'application/json', ...(res.status === 401 ? cleared : {}) },
  });
}

/** Segundo paso del ingreso: el código de la app o uno de recuperación. */
export async function handleLoginSecondFactor(req: Request, config: BffConfig): Promise<Response> {
  if (!isSameOrigin(req)) return forbidden();
  const challenge = readCookie(req.headers.get('cookie'), SECOND_FACTOR_COOKIE);
  if (!challenge) return json(401, { message: 'Pasaron más de 5 minutos. Ingresá de nuevo con tu contraseña.' });
  const body = await readJsonBody(req);
  if (!body.ok) return json(400, { message: 'Datos inválidos' });
  const { code } = JSON.parse(body.text) as { code?: unknown };
  let res: Response;
  try {
    res = await (config.fetch ?? fetch)(`${config.apiUrl}/auth/login/second-factor`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ challenge, code }),
    });
  } catch {
    return unreachable();
  }
  const answer = (await res.json().catch(() => ({}))) as { accessToken?: unknown };
  if (res.status !== 200 || typeof answer.accessToken !== 'string') {
    return json(res.status === 200 ? 502 : res.status, answer);
  }
  const headers = new Headers();
  headers.append('set-cookie', sessionCookie(answer.accessToken, SESSION_MAX_AGE_SECONDS, config));
  headers.append('set-cookie', cookieOf(SECOND_FACTOR_COOKIE, '', 0, config));
  return new Response(null, { status: 204, headers });
}

/** Reenvía a una ruta de la API para activar el doble factor, con la sesión. */
async function forwardWithSession(
  req: Request,
  apiPath: string,
  config: BffConfig,
): Promise<Response | { status: number; body: Record<string, unknown> }> {
  if (!isSameOrigin(req)) return forbidden();
  const token = readSessionToken(req.headers.get('cookie'));
  if (!token) return json(401, { message: 'Tu sesión venció. Ingresá de nuevo.' });
  const text = await req.text();
  if (text !== '') {
    try {
      JSON.parse(text);
    } catch {
      return json(400, { message: 'Datos inválidos' });
    }
  }
  try {
    const res = await (config.fetch ?? fetch)(`${config.apiUrl}${apiPath}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, ...(text !== '' ? { 'content-type': 'application/json' } : {}) },
      body: text !== '' ? text : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return unreachable();
  }
}

/** Clave nueva para la app de códigos. */
export async function handleSecondFactorSetup(req: Request, config: BffConfig): Promise<Response> {
  const result = await forwardWithSession(req, '/auth/second-factor/setup', config);
  return result instanceof Response ? result : json(result.status, result.body);
}

/**
 * Activa el doble factor. La API cierra las demás sesiones y devuelve una nueva: va a la cookie, y
 * a la página llegan solo los códigos de recuperación.
 */
export async function handleSecondFactorEnable(req: Request, config: BffConfig): Promise<Response> {
  const result = await forwardWithSession(req, '/auth/second-factor/enable', config);
  if (result instanceof Response) return result;
  const { accessToken, recoveryCodes } = result.body;
  if (result.status !== 200 || typeof accessToken !== 'string') {
    return json(result.status === 200 ? 502 : result.status, result.body);
  }
  return json(200, { recoveryCodes }, { 'set-cookie': sessionCookie(accessToken, SESSION_MAX_AGE_SECONDS, config) });
}

export async function handleActivate(req: Request, config: BffConfig): Promise<Response> {
  const result = await forwardPublic(req, '/auth/activate', config);
  return result instanceof Response ? result : json(result.status, result.body);
}

/** Contraseña nueva con el enlace que generó la administración. No abre sesión: después se ingresa. */
export async function handleResetPassword(req: Request, config: BffConfig): Promise<Response> {
  const result = await forwardPublic(req, '/auth/reset-password', config);
  return result instanceof Response ? result : json(result.status, result.body);
}

/** «Olvidé mi contraseña» desde el ingreso: le avisa a la administración. Nunca lleva la sesión. */
export async function handlePasswordHelp(req: Request, config: BffConfig): Promise<Response> {
  const result = await forwardPublic(req, '/auth/password-help', config);
  return result instanceof Response ? result : json(result.status, result.body);
}

/**
 * Datos que completa un invitado desde su enlace, sin cuenta. Va a la ruta pública de esa
 * invitación y nunca lleva la sesión de quien tenga el panel abierto en ese navegador.
 */
export async function handleGuestUpdate(req: Request, token: string, config: BffConfig): Promise<Response> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(token)) return json(404, { message: 'La invitación no existe.' });
  const result = await forwardPublic(req, `/public/invitations/${token}/guest`, config);
  return result instanceof Response ? result : json(result.status, result.body);
}

/** Reenvía un pedido del panel a la API con el token de la sesión. */
export async function handleProxy(req: Request, path: string[], config: BffConfig): Promise<Response> {
  if (!PROXY_ROOTS.includes(path[0]) || path.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return json(404, { message: 'No existe' });
  }
  const token = readSessionToken(req.headers.get('cookie'));
  if (!token) return json(401, { message: 'Tu sesión venció. Ingresá de nuevo.' });
  const reads = req.method === 'GET' || req.method === 'HEAD';
  if (!reads && !isSameOrigin(req)) return forbidden();
  // Una lectura no trae Origin, pero el navegador avisa desde dónde se pidió. Otro sitio no
  // puede leer la respuesta; igual se frena, porque una descarga deja rastro en la auditoría.
  const site = req.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin' && site !== 'none') return forbidden();

  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  let body: string | undefined;
  if (!reads) {
    body = await req.text();
    if (body !== '') headers['content-type'] = 'application/json';
    else body = undefined;
  }
  const target = `${config.apiUrl}/${path.map(encodeURIComponent).join('/')}${new URL(req.url).search}`;
  let res: Response;
  try {
    res = await (config.fetch ?? fetch)(target, { method: req.method, headers, body });
  } catch {
    return unreachable();
  }

  const extra: Record<string, string> = res.status === 401 ? { 'set-cookie': sessionCookie('', 0, config) } : {};
  if (res.status === 204) return new Response(null, { status: 204, headers: extra });
  // El cuerpo pasa como bytes: además de JSON, la API devuelve fotos y planillas.
  // Casi todo lo que pasa por acá son datos de personas: si la API no dice otra cosa, no se guarda.
  const cacheControl = res.headers.get('cache-control') ?? 'private, no-store';
  // Una planilla para descargar trae su nombre de archivo.
  const disposition = res.headers.get('content-disposition');
  return new Response(await res.arrayBuffer(), {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'x-content-type-options': 'nosniff',
      'cache-control': cacheControl,
      ...(disposition ? { 'content-disposition': disposition } : {}),
      ...extra,
    },
  });
}
