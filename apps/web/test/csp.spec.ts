import { contentSecurityPolicy, newNonce } from '../src/server/csp';

const directives = (policy: string) =>
  Object.fromEntries(
    policy
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name, values];
      }),
  );

describe('política de contenido del panel', () => {
  test('los scripts corren solo del propio panel y con el número de un solo uso de esa página', () => {
    const csp = directives(contentSecurityPolicy('abc123', false));
    expect(csp['script-src']).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'self'"]);
    expect(csp['form-action']).toEqual(["'self'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['connect-src']).toEqual(["'self'"]);
    expect(csp['worker-src']).toEqual(["'self'"]);
  });

  test('las fotos que arma el navegador (cámara, foto achicada, firma) se pueden mostrar', () => {
    const csp = directives(contentSecurityPolicy('n', false));
    expect(csp['img-src']).toEqual(["'self'", 'blob:', 'data:']);
    expect(csp['media-src']).toEqual(["'self'", 'blob:']);
  });

  test('no fuerza HTTPS: la PC de pruebas funciona sin certificado dentro de la red', () => {
    expect(contentSecurityPolicy('n', false)).not.toContain('upgrade-insecure-requests');
  });

  test('en desarrollo React necesita eval; en producción no', () => {
    expect(directives(contentSecurityPolicy('n', true))['script-src']).toContain("'unsafe-eval'");
    expect(directives(contentSecurityPolicy('n', false))['script-src']).not.toContain("'unsafe-eval'");
  });

  test('cada página lleva un número distinto, difícil de adivinar', () => {
    const a = newNonce();
    const b = newNonce();
    expect(a).not.toBe(b);
    expect(Buffer.from(a, 'base64').length).toBeGreaterThanOrEqual(16);
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});
