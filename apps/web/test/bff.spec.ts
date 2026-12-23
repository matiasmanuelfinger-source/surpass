import {
  BffConfig,
  SESSION_COOKIE,
  handleActivate,
  handleGuestUpdate,
  SECOND_FACTOR_COOKIE,
  handleLogin,
  handleLoginSecondFactor,
  handleSecondFactorEnable,
  handleSecondFactorSetup,
  handleLogout,
  handleLogoutEverywhere,
  handleProxy,
  handleResetPassword,
  handlePasswordHelp,
} from '../src/server/bff';

const ORIGIN = 'https://panel.surpass.test';
const API = 'http://api.interna:3000';

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}

/** API simulada: registra cada llamada y responde lo que se le indique. */
function fakeApi(status: number, body?: unknown) {
  const calls: Call[] = [];
  const fetchFn = async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : null,
    });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: body === undefined ? {} : { 'content-type': 'application/json', 'set-cookie': 'intruso=1' },
    });
  };
  return { calls, fetchFn: fetchFn as typeof fetch };
}

const config = (fetchFn: typeof fetch, secureCookies = false): BffConfig => ({ apiUrl: API, secureCookies, fetch: fetchFn });

function browserRequest(
  path: string,
  opts: { method?: string; body?: unknown; origin?: string | null; cookie?: string; rawBody?: string } = {},
): Request {
  const headers = new Headers({ host: 'panel.surpass.test' });
  if (opts.origin !== null) headers.set('origin', opts.origin ?? ORIGIN);
  if (opts.cookie) headers.set('cookie', opts.cookie);
  let body: string | undefined;
  if (opts.rawBody !== undefined) body = opts.rawBody;
  else if (opts.body !== undefined) body = JSON.stringify(opts.body);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`${ORIGIN}${path}`, { method: opts.method ?? 'GET', headers, body });
}

const sessionCookie = `${SESSION_COOKIE}=token-de-prueba`;

describe('ingreso desde el panel', () => {
  const credentials = { email: 'ana@example.com', password: 'una-clave-larga' };

  test('con credenciales correctas guarda la sesión en una cookie que el navegador no deja leer a la página', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    const res = await handleLogin(browserRequest('/api/session', { method: 'POST', body: credentials }), config(api.fetchFn));
    expect(res.status).toBe(204);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${SESSION_COOKIE}=jwt-123`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=43200');
    expect(await res.text()).toBe('');
    expect(api.calls).toEqual([
      expect.objectContaining({ url: `${API}/auth/login`, method: 'POST', body: JSON.stringify(credentials) }),
    ]);
  });

  test('en producción la cookie viaja solo por HTTPS', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    const dev = await handleLogin(browserRequest('/api/session', { method: 'POST', body: credentials }), config(api.fetchFn));
    const prod = await handleLogin(
      browserRequest('/api/session', { method: 'POST', body: credentials }),
      config(api.fetchFn, true),
    );
    expect(dev.headers.get('set-cookie')).not.toContain('Secure');
    expect(prod.headers.get('set-cookie')).toContain('Secure');
  });

  test('con credenciales incorrectas devuelve el mensaje de la API y no crea sesión', async () => {
    const api = fakeApi(401, { message: 'Correo o contraseña incorrectos' });
    const res = await handleLogin(browserRequest('/api/session', { method: 'POST', body: credentials }), config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'Correo o contraseña incorrectos' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('rechaza un pedido que viene de otro sitio sin llamar a la API', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    const res = await handleLogin(
      browserRequest('/api/session', { method: 'POST', body: credentials, origin: 'https://sitio-malicioso.test' }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(403);
    expect(api.calls).toEqual([]);
  });

  test('rechaza un pedido sin origen declarado', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    const res = await handleLogin(
      browserRequest('/api/session', { method: 'POST', body: credentials, origin: null }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(403);
  });

  test('un cuerpo que no es JSON responde 400', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    const res = await handleLogin(browserRequest('/api/session', { method: 'POST', rawBody: 'no es json' }), config(api.fetchFn));
    expect(res.status).toBe(400);
    expect(api.calls).toEqual([]);
  });

  test('pasa a la API la dirección de red que informó el proxy de adelante, para contar los intentos', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    const req = browserRequest('/api/session', { method: 'POST', body: credentials });
    req.headers.set('x-surpass-client-ip', '198.51.100.7');
    await handleLogin(req, config(api.fetchFn));
    expect(api.calls[0].headers.get('x-surpass-client-ip')).toBe('198.51.100.7');
  });

  test('sin proxy adelante no inventa una dirección', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-123' });
    await handleLogin(browserRequest('/api/session', { method: 'POST', body: credentials }), config(api.fetchFn));
    expect(api.calls[0].headers.has('x-surpass-client-ip')).toBe(false);
  });

  test('si la API no responde devuelve 502 con un mensaje claro', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const res = await handleLogin(browserRequest('/api/session', { method: 'POST', body: credentials }), config(down));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ message: 'No se pudo conectar con el servidor. Probá de nuevo en un momento.' });
  });
});

describe('ingreso con doble factor', () => {
  const credentials = { email: 'ana@example.com', password: 'una-clave-larga' };
  const challengeCookie = `${SECOND_FACTOR_COOKIE}=paso-firmado`;
  const second = (opts: { cookie?: string; origin?: string; body?: unknown } = {}) =>
    browserRequest('/api/session/second-factor', { method: 'POST', body: { code: '123456' }, cookie: challengeCookie, ...opts });

  test('después de la contraseña guarda el paso en una cookie aparte y pide el código, sin abrir sesión', async () => {
    const api = fakeApi(200, { secondFactor: true, challenge: 'paso-firmado' });
    const res = await handleLogin(browserRequest('/api/session', { method: 'POST', body: credentials }), config(api.fetchFn));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ secondFactor: true });
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${SECOND_FACTOR_COOKIE}=paso-firmado`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Max-Age=300');
    expect(cookie).not.toContain(`${SESSION_COOKIE}=`);
  });

  test('con el código manda el paso y el código a la API, abre la sesión y borra el paso', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-2fa' });
    const res = await handleLoginSecondFactor(second(), config(api.fetchFn));
    expect(res.status).toBe(204);
    expect(api.calls).toEqual([
      expect.objectContaining({
        url: `${API}/auth/login/second-factor`,
        method: 'POST',
        body: JSON.stringify({ challenge: 'paso-firmado', code: '123456' }),
      }),
    ]);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith(`${SESSION_COOKIE}=jwt-2fa`) && c.includes('HttpOnly'))).toBe(true);
    expect(cookies.some((c) => c.startsWith(`${SECOND_FACTOR_COOKIE}=;`) && c.includes('Max-Age=0'))).toBe(true);
  });

  test('con un código equivocado devuelve el mensaje de la API y no abre sesión', async () => {
    const api = fakeApi(401, { message: 'El código no es válido. Escribí el que muestra la app ahora.' });
    const res = await handleLoginSecondFactor(second(), config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'El código no es válido. Escribí el que muestra la app ahora.' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('sin el paso de la contraseña pide ingresar de nuevo, sin llamar a la API', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-2fa' });
    const res = await handleLoginSecondFactor(second({ cookie: '' }), config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'Pasaron más de 5 minutos. Ingresá de nuevo con tu contraseña.' });
    expect(api.calls).toEqual([]);
  });

  test('rechaza un código que viene de otro sitio', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-2fa' });
    const res = await handleLoginSecondFactor(second({ origin: 'https://otro.test' }), config(api.fetchFn));
    expect(res.status).toBe(403);
    expect(api.calls).toEqual([]);
  });
});

describe('activación del doble factor desde el panel', () => {
  test('pide la clave para la app con la sesión', async () => {
    const api = fakeApi(201, { secret: 'ABC', otpauthUrl: 'otpauth://totp/x' });
    const res = await handleSecondFactorSetup(
      browserRequest('/api/second-factor/setup', { method: 'POST', cookie: sessionCookie }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ secret: 'ABC', otpauthUrl: 'otpauth://totp/x' });
    expect(api.calls[0]).toMatchObject({ url: `${API}/auth/second-factor/setup`, method: 'POST' });
    expect(api.calls[0].headers.get('authorization')).toBe('Bearer token-de-prueba');
  });

  test('al activarlo guarda la sesión nueva en la cookie y a la página le da solo los códigos de recuperación', async () => {
    const api = fakeApi(200, { accessToken: 'jwt-nuevo', recoveryCodes: ['aaaa-bbbb'] });
    const res = await handleSecondFactorEnable(
      browserRequest('/api/second-factor/enable', { method: 'POST', cookie: sessionCookie, body: { code: '123456' } }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recoveryCodes: ['aaaa-bbbb'] });
    expect(res.headers.get('set-cookie')).toContain(`${SESSION_COOKIE}=jwt-nuevo`);
    expect(api.calls[0]).toMatchObject({
      url: `${API}/auth/second-factor/enable`,
      method: 'POST',
      body: JSON.stringify({ code: '123456' }),
    });
  });

  test('con un código equivocado devuelve el mensaje y deja la sesión como estaba', async () => {
    const api = fakeApi(400, { message: 'El código no es válido. Escribí el que muestra la app ahora.' });
    const res = await handleSecondFactorEnable(
      browserRequest('/api/second-factor/enable', { method: 'POST', cookie: sessionCookie, body: { code: '000000' } }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('sin sesión o desde otro sitio no llega a la API', async () => {
    const api = fakeApi(201, {});
    const noSession = await handleSecondFactorSetup(
      browserRequest('/api/second-factor/setup', { method: 'POST' }),
      config(api.fetchFn),
    );
    expect(noSession.status).toBe(401);
    const foreign = await handleSecondFactorEnable(
      browserRequest('/api/second-factor/enable', {
        method: 'POST',
        cookie: sessionCookie,
        body: { code: '1' },
        origin: 'https://otro.test',
      }),
      config(api.fetchFn),
    );
    expect(foreign.status).toBe(403);
    expect(api.calls).toEqual([]);
  });
});

describe('cierre de sesión', () => {
  const leave = (opts: { cookie?: string; origin?: string } = { cookie: sessionCookie }) =>
    browserRequest('/api/session', { method: 'DELETE', ...opts });

  test('borra la cookie de sesión', async () => {
    const res = await handleLogout(leave(), config(fakeApi(204).fetchFn));
    expect(res.status).toBe(204);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${SESSION_COOKIE}=;`);
    expect(cookie).toContain('Max-Age=0');
  });

  test('avisa a la API, así el token deja de servir aunque alguien lo haya copiado', async () => {
    const api = fakeApi(204);
    await handleLogout(leave(), config(api.fetchFn));
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ url: `${API}/auth/logout`, method: 'POST' });
    expect(api.calls[0].headers.get('authorization')).toBe('Bearer token-de-prueba');
  });

  test('si la API no responde o ya no reconoce la sesión, igual borra la cookie', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    for (const api of [down, fakeApi(401, { message: 'Sesión inválida o vencida' }).fetchFn]) {
      const res = await handleLogout(leave(), config(api));
      expect(res.status).toBe(204);
      expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    }
  });

  test('sin sesión no hay nada que avisar', async () => {
    const api = fakeApi(204);
    const res = await handleLogout(leave({}), config(api.fetchFn));
    expect(res.status).toBe(204);
    expect(api.calls).toHaveLength(0);
  });

  test('rechaza un pedido que viene de otro sitio, sin cerrar nada', async () => {
    const api = fakeApi(204);
    const res = await handleLogout(leave({ cookie: sessionCookie, origin: 'https://otro.test' }), config(api.fetchFn));
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(api.calls).toHaveLength(0);
  });
});

describe('cierre de la sesión en todos los dispositivos', () => {
  const leaveAll = (opts: { cookie?: string; origin?: string } = { cookie: sessionCookie }) =>
    browserRequest('/api/session/all', { method: 'DELETE', ...opts });

  test('le pide a la API que cierre todas las sesiones y borra la cookie', async () => {
    const api = fakeApi(204);
    const res = await handleLogoutEverywhere(leaveAll(), config(api.fetchFn));
    expect(res.status).toBe(204);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ url: `${API}/auth/logout-all`, method: 'POST' });
    expect(api.calls[0].headers.get('authorization')).toBe('Bearer token-de-prueba');
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  test('si la API no responde, avisa y no borra la cookie: las otras sesiones siguen abiertas', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const res = await handleLogoutEverywhere(leaveAll(), config(down));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ message: 'No se pudo conectar con el servidor. Probá de nuevo en un momento.' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('si la sesión ya no sirve, lo dice y borra la cookie', async () => {
    const api = fakeApi(401, { message: 'Sesión inválida o vencida' });
    const res = await handleLogoutEverywhere(leaveAll(), config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'Sesión inválida o vencida' });
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  test('sin sesión no hay nada que cerrar', async () => {
    const api = fakeApi(204);
    const res = await handleLogoutEverywhere(leaveAll({}), config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(api.calls).toHaveLength(0);
  });

  test('rechaza un pedido que viene de otro sitio, sin cerrar nada', async () => {
    const api = fakeApi(204);
    const res = await handleLogoutEverywhere(leaveAll({ cookie: sessionCookie, origin: 'https://otro.test' }), config(api.fetchFn));
    expect(res.status).toBe(403);
    expect(api.calls).toHaveLength(0);
  });
});

describe('activación de la cuenta desde el panel', () => {
  test('envía el enlace y la contraseña a la API y devuelve su respuesta', async () => {
    const api = fakeApi(200, { email: 'ana@example.com' });
    const body = { token: 'abc', password: 'una-clave-larga' };
    const res = await handleActivate(browserRequest('/api/activate', { method: 'POST', body }), config(api.fetchFn));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'ana@example.com' });
    expect(api.calls).toEqual([expect.objectContaining({ url: `${API}/auth/activate`, method: 'POST', body: JSON.stringify(body) })]);
  });

  test('rechaza un pedido que viene de otro sitio', async () => {
    const api = fakeApi(200, { email: 'ana@example.com' });
    const res = await handleActivate(
      browserRequest('/api/activate', { method: 'POST', body: {}, origin: 'https://otro.test' }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(403);
    expect(api.calls).toEqual([]);
  });
});

describe('olvidé mi contraseña desde el ingreso', () => {
  test('manda el correo a la API sin la sesión del navegador y devuelve su respuesta', async () => {
    const api = fakeApi(202, { message: 'Si ese correo tiene una cuenta…' });
    const res = await handlePasswordHelp(
      browserRequest('/api/password-help', { method: 'POST', body: { email: 'ana@example.com' }, cookie: sessionCookie }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ message: 'Si ese correo tiene una cuenta…' });
    expect(api.calls).toEqual([
      expect.objectContaining({ url: `${API}/auth/password-help`, method: 'POST', body: JSON.stringify({ email: 'ana@example.com' }) }),
    ]);
    expect(api.calls[0].headers.get('authorization')).toBeNull();
  });
});

describe('cambio de contraseña con un enlace desde el panel', () => {
  test('envía el enlace y la contraseña nueva a la API y devuelve su respuesta, sin abrir sesión', async () => {
    const api = fakeApi(200, { email: 'ana@example.com' });
    const body = { token: 'abc', password: 'una-clave-nueva-larga' };
    const res = await handleResetPassword(browserRequest('/api/reset-password', { method: 'POST', body }), config(api.fetchFn));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'ana@example.com' });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(api.calls).toEqual([
      expect.objectContaining({ url: `${API}/auth/reset-password`, method: 'POST', body: JSON.stringify(body) }),
    ]);
  });

  test('no manda la sesión de quien tenga el panel abierto en ese navegador', async () => {
    const api = fakeApi(200, { email: 'ana@example.com' });
    await handleResetPassword(
      browserRequest('/api/reset-password', { method: 'POST', body: { token: 'abc', password: 'x' }, cookie: sessionCookie }),
      config(api.fetchFn),
    );
    expect(api.calls[0].headers.get('authorization')).toBeNull();
  });

  test('devuelve el error de la API tal cual', async () => {
    const api = fakeApi(400, { message: 'El enlace no es válido o ya venció. Pedí uno nuevo a la administración.' });
    const res = await handleResetPassword(
      browserRequest('/api/reset-password', { method: 'POST', body: { token: 'viejo', password: 'una-clave-nueva-larga' } }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).message).toBe('El enlace no es válido o ya venció. Pedí uno nuevo a la administración.');
  });

  test('rechaza un pedido que viene de otro sitio', async () => {
    const api = fakeApi(200, { email: 'ana@example.com' });
    const res = await handleResetPassword(
      browserRequest('/api/reset-password', { method: 'POST', body: {}, origin: 'https://otro.test' }),
      config(api.fetchFn),
    );
    expect(res.status).toBe(403);
    expect(api.calls).toEqual([]);
  });
});

describe('datos que completa un invitado desde su enlace', () => {
  const token = 'qKq7u7u7zMzN3d3u7u7u7j8rjB6dSk5vinscLT5PWmtlpT9fYx2n4kd0rUI';
  const body = { documentNumber: '30111222' };
  const send = (tokenInPath: string, opts: { origin?: string; cookie?: string } = {}) => {
    const api = fakeApi(200, { hasDocument: true });
    const req = browserRequest('/api/invitacion/x', { method: 'POST', body, ...opts });
    return handleGuestUpdate(req, tokenInPath, config(api.fetchFn)).then((res) => ({ res, calls: api.calls }));
  };

  test('viajan a la ruta pública de esa invitación y vuelve la respuesta de la API', async () => {
    const { res, calls } = await send(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hasDocument: true });
    expect(calls).toEqual([
      expect.objectContaining({ url: `${API}/public/invitations/${token}/guest`, method: 'POST', body: JSON.stringify(body) }),
    ]);
  });

  test('no llevan la sesión de quien tenga el panel abierto en ese navegador', async () => {
    const { calls } = await send(token, { cookie: sessionCookie });
    expect(calls[0].headers.get('authorization')).toBeNull();
    expect(calls[0].headers.get('cookie')).toBeNull();
  });

  test('un pedido que viene de otro sitio se rechaza', async () => {
    const { res, calls } = await send(token, { origin: 'https://otro.test' });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test.each([['../auth/login'], ['a/b'], [''], ['a?b=1'], ['%2e%2e'], ['x'.repeat(101)]])(
    'un enlace con forma rara (%p) no llega a la API',
    async (strange) => {
      const { res, calls } = await send(strange);
      expect(res.status).toBe(404);
      expect(calls).toEqual([]);
    },
  );
});

describe('pedidos del panel a la API', () => {
  test('sin sesión responde 401 y no llama a la API', async () => {
    const api = fakeApi(200, []);
    const res = await handleProxy(browserRequest('/api/backend/communities'), ['communities'], config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(api.calls).toEqual([]);
  });

  test('una consulta viaja con el token de la sesión y conserva los parámetros', async () => {
    const api = fakeApi(200, [{ id: '1' }]);
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/persons?search=P%C3%A9rez', { cookie: sessionCookie, origin: null }),
      ['communities', 'c1', 'persons'],
      config(api.fetchFn),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: '1' }]);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].url).toBe(`${API}/communities/c1/persons?search=P%C3%A9rez`);
    expect(api.calls[0].headers.get('authorization')).toBe('Bearer token-de-prueba');
  });

  test('la cookie del navegador no se reenvía a la API ni vuelven cookies de la API', async () => {
    const api = fakeApi(200, []);
    const res = await handleProxy(
      browserRequest('/api/backend/communities', { cookie: `otra=1; ${sessionCookie}` }),
      ['communities'],
      config(api.fetchFn),
    );
    expect(api.calls[0].headers.get('cookie')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('un alta viaja con su cuerpo', async () => {
    const api = fakeApi(201, { id: 'l1', code: '12' });
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/lots', { method: 'POST', body: { code: '12' }, cookie: sessionCookie }),
      ['communities', 'c1', 'lots'],
      config(api.fetchFn),
    );
    expect(res.status).toBe(201);
    expect(api.calls[0]).toMatchObject({ method: 'POST', body: JSON.stringify({ code: '12' }) });
    expect(api.calls[0].headers.get('content-type')).toBe('application/json');
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('un %s que viene de otro sitio se rechaza sin llamar a la API', async (method) => {
    const api = fakeApi(200, {});
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/lots', {
        method,
        body: method === 'DELETE' ? undefined : { code: '12' },
        cookie: sessionCookie,
        origin: 'https://sitio-malicioso.test',
      }),
      ['communities', 'c1', 'lots'],
      config(api.fetchFn),
    );
    expect(res.status).toBe(403);
    expect(api.calls).toEqual([]);
  });

  test('una respuesta sin contenido se devuelve sin contenido', async () => {
    const api = fakeApi(204);
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/members/u1/roles/guard', { method: 'DELETE', cookie: sessionCookie }),
      ['communities', 'c1', 'members', 'u1', 'roles', 'guard'],
      config(api.fetchFn),
    );
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  test('si la API dice que la sesión no vale, se borra la cookie', async () => {
    const api = fakeApi(401, { message: 'Sesión inválida' });
    const res = await handleProxy(browserRequest('/api/backend/me', { cookie: sessionCookie }), ['me'], config(api.fetchFn));
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  test('un error de la API llega con su estado y su detalle', async () => {
    const detail = { message: 'Datos inválidos', errors: [{ field: 'code', message: 'Requerido' }] };
    const api = fakeApi(400, detail);
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/lots', { method: 'POST', body: {}, cookie: sessionCookie }),
      ['communities', 'c1', 'lots'],
      config(api.fetchFn),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(detail);
  });

  test('la facturación de la plataforma viaja a la API; los avisos de pago públicos, no', async () => {
    const api = fakeApi(200, {});
    const res = await handleProxy(
      browserRequest('/api/backend/platform/billing/plans/completo', {
        method: 'PUT',
        body: { pricePerUnit: 1, setupFee: 0 },
        cookie: sessionCookie,
      }),
      ['platform', 'billing', 'plans', 'completo'],
      config(api.fetchFn),
    );
    expect(res.status).toBe(200);
    expect(api.calls[0].url).toBe(`${API}/platform/billing/plans/completo`);
    const hook = await handleProxy(
      browserRequest('/api/backend/public/payments/mercadopago/c1', { method: 'POST', body: {}, cookie: sessionCookie }),
      ['public', 'payments', 'mercadopago', 'c1'],
      config(api.fetchFn),
    );
    expect(hook.status).toBe(404);
    expect(api.calls).toHaveLength(1);
  });

  test.each([[['auth', 'login']], [['health']], [['communities', '..', 'auth']], [[]]])(
    'la ruta %j no se puede alcanzar por este camino',
    async (path) => {
      const api = fakeApi(200, {});
      const res = await handleProxy(browserRequest('/api/backend/x', { cookie: sessionCookie }), path, config(api.fetchFn));
      expect(res.status).toBe(404);
      expect(api.calls).toEqual([]);
    },
  );

  test('cada tramo de la ruta se codifica para que no pueda cambiar de destino', async () => {
    const api = fakeApi(200, {});
    await handleProxy(
      browserRequest('/api/backend/x', { cookie: sessionCookie }),
      ['communities', 'a/b?c=1#d'],
      config(api.fetchFn),
    );
    expect(api.calls[0].url).toBe(`${API}/communities/a%2Fb%3Fc%3D1%23d`);
  });

  test('una foto llega byte por byte, como imagen y sin quedar guardada en el navegador', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x80, 0xc3, 0x28, 0xff, 0xd9]);
    const photoApi = (async () =>
      new Response(jpeg, {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' },
      })) as unknown as typeof fetch;
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/movements/m1/photo', { cookie: sessionCookie }),
      ['communities', 'c1', 'movements', 'm1', 'photo'],
      config(photoApi),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(jpeg);
  });

  test('una planilla llega como descarga, con el nombre de archivo que le puso la API', async () => {
    const csv = new Uint8Array(Buffer.from('\uFEFFFecha;Hora\r\n05/03/2021;23:30\r\n', 'utf8'));
    const disposition = 'attachment; filename="movimientos_2021-03-01_a_2021-03-31.csv"';
    const sheetApi = (async () =>
      new Response(csv, {
        status: 200,
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': disposition, 'cache-control': 'private, no-store' },
      })) as unknown as typeof fetch;
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/reports/movements/export?from=2021-03-01&to=2021-03-31', { cookie: sessionCookie }),
      ['communities', 'c1', 'reports', 'movements', 'export'],
      config(sheetApi),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(disposition);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(csv);
  });

  describe('una lectura pedida desde otro sitio', () => {
    const exportPath = ['communities', 'c1', 'reports', 'movements', 'export'];
    const ask = (site: string | null) => {
      const req = browserRequest('/api/backend/communities/c1/reports/movements/export', { cookie: sessionCookie, origin: null });
      if (site !== null) req.headers.set('sec-fetch-site', site);
      return req;
    };

    // Un enlace en otra página no puede bajar una planilla ni dejar a la persona en la auditoría.
    test.each(['cross-site', 'same-site'])('se rechaza sin llegar a la API (%s)', async (site) => {
      const api = fakeApi(200, {});
      const res = await handleProxy(ask(site), exportPath, config(api.fetchFn));
      expect(res.status).toBe(403);
      expect(api.calls).toHaveLength(0);
    });

    test.each([
      ['desde el propio panel', 'same-origin'],
      ['escribiendo la dirección', 'none'],
      ['con un navegador que no informa el origen', null],
    ])('pasa %s', async (_what, site) => {
      const api = fakeApi(200, {});
      const res = await handleProxy(ask(site), exportPath, config(api.fetchFn));
      expect(res.status).toBe(200);
      expect(api.calls).toHaveLength(1);
    });
  });

  test('lo que la API no marca para guardar, el navegador no lo guarda', async () => {
    const res = await handleProxy(
      browserRequest('/api/backend/communities/c1/persons', { cookie: sessionCookie }),
      ['communities', 'c1', 'persons'],
      config(fakeApi(200, [{ fullName: 'Ana Gómez', documentNumber: '30123456' }]).fetchFn),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  test('si la API no responde devuelve 502', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const res = await handleProxy(browserRequest('/api/backend/me', { cookie: sessionCookie }), ['me'], config(down));
    expect(res.status).toBe(502);
  });
});
