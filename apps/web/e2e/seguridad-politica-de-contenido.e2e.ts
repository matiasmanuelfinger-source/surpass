import { expect, test } from '@playwright/test';

/**
 * Política de contenido estricta: cada página del panel sale con su número de un solo uso y solo
 * corren los scripts del propio panel que lo llevan. Un script metido en la página (por ejemplo,
 * por un dato mal escapado) no corre.
 *
 * El nombre del archivo importa: panel.e2e.ts tiene que correr primero.
 */
test('cada página trae su política y un número distinto para sus scripts', async ({ page }) => {
  const first = await page.goto('/ingresar');
  const policy = first!.headers()['content-security-policy'];
  expect(policy).toContain("script-src 'self' 'nonce-");
  expect(policy).toContain("'strict-dynamic'");
  expect(policy).toContain("object-src 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  const nonce = /'nonce-([^']+)'/.exec(policy)![1];
  // Los scripts de Next llevan el número de esta página, y la página anda (se puede escribir).
  const scripts = await page.locator('script').evaluateAll((list) => list.map((s) => (s as HTMLScriptElement).nonce));
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.every((n) => n === nonce)).toBe(true);
  await page.getByLabel('Correo').fill('nadie@example.com');
  await expect(page.getByLabel('Correo')).toHaveValue('nadie@example.com');

  const second = await page.goto('/ingresar');
  expect(/'nonce-([^']+)'/.exec(second!.headers()['content-security-policy'])![1]).not.toBe(nonce);
});

test('un script metido en la página no corre', async ({ page }) => {
  // Como si un dato mal escapado metiera un script en el HTML que manda el panel.
  await page.route('**/ingresar', async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      '<body>',
      '<body><script>window.__metido = true</script><img src="x" onerror="window.__atributo = true">',
    );
    await route.fulfill({ response, body: html });
  });
  const blocked: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().includes('Content Security Policy')) blocked.push(m.text());
  });
  await page.goto('/ingresar');
  await expect(page.getByLabel('Correo')).toBeVisible();
  const ran = await page.evaluate(() => {
    const w = window as unknown as Record<string, boolean | undefined>;
    return { script: Boolean(w.__metido), handler: Boolean(w.__atributo) };
  });
  expect(ran).toEqual({ script: false, handler: false });
  expect(blocked.length).toBeGreaterThanOrEqual(1);
  // Lo que el panel arma con datos (por ejemplo, con innerHTML) tampoco corre.
  const fromData = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const box = document.createElement('div');
        box.innerHTML = '<img src="y" onerror="window.__dato = true">';
        document.body.appendChild(box);
        setTimeout(() => resolve(Boolean((window as unknown as { __dato?: boolean }).__dato)), 500);
      }),
  );
  expect(fromData).toBe(false);
});

test('la página de una dirección que no existe también trae la política', async ({ page }) => {
  const res = await page.goto('/no-existe-esta-pagina');
  expect(res!.status()).toBe(404);
  expect(res!.headers()['content-security-policy']).toContain("'strict-dynamic'");
});
