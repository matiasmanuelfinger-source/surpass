import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/** PNG mínimo de `width` × `height`: firma y bloque IHDR (lo que la API mira para el tamaño). */
function png(width: number, height: number, extra = 0): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr.set([8, 6, 0, 0, 0], 16);
  const end = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(extra), end]);
}
const dataUrl = (bytes: Buffer, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;

/**
 * Marca del barrio: la administración elige el color del panel, un color de acento, el logo y la
 * dirección de su pantalla de ingreso (`/ingresar/<dirección>`). La pantalla de ingreso del barrio
 * se arma con una ruta pública que devuelve lo mínimo: nombre, colores y si hay logo.
 */
describe('marca del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  // Sin guion al final: el corte a 30 caracteres no puede dejar la dirección terminando en guion.
  const slug = unique('los-robles')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 30)
    .replace(/-+$/, '');

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const brand = (barrio = barrioA) => `/communities/${barrio}/brand`;
  const save = (body: Record<string, unknown>, who = 'adminA', barrio = barrioA) =>
    api().put(brand(barrio)).set(as(who)).send(body);
  const auditOf = (action: string) =>
    db.withCommunity(barrioA, async (tx) =>
      (
        await tx.query<{ detail: Record<string, unknown> }>(
          'select detail from audit_log where community_id = $1 and action = $2 order by id',
          [barrioA, action],
        )
      ).rows,
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Los Robles con Marca' });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('de entrada el barrio usa la marca de SurPass', async () => {
    const res = await api().get(brand()).set(as('adminA')).expect(200);
    expect(res.body).toEqual({ name: 'Los Robles con Marca', loginSlug: null, color: null, accent: null, logo: null });
  });

  test('la administración guarda la dirección de ingreso y los colores; se audita lo que cambió', async () => {
    const res = await save({ loginSlug: slug, color: '#123A5C', accent: '#F2C14E' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ loginSlug: slug, color: '#123a5c', accent: '#f2c14e', logo: null });
    expect((await auditOf('community.brand_update')).at(-1)?.detail).toEqual({
      changed: {
        loginSlug: { from: null, to: slug },
        brandColor: { from: null, to: '#123a5c' },
        accentColor: { from: null, to: '#f2c14e' },
      },
    });
    // Guardar lo mismo no deja otra entrada.
    const before = (await auditOf('community.brand_update')).length;
    await save({ loginSlug: slug, color: '#123a5c', accent: '#f2c14e' }).expect(200);
    expect(await auditOf('community.brand_update')).toHaveLength(before);
  });

  test('la lista de barrios de cada usuario lleva la marca, para el panel', async () => {
    const res = await api().get('/communities').set(as('guardA')).expect(200);
    const mine = res.body.find((c: { id: string }) => c.id === barrioA);
    expect(mine.brand).toEqual({ color: '#123a5c', accent: '#f2c14e', logoVersion: null });
  });

  test.each([
    ['un color que no es un color', { color: 'azul' }],
    ['un color de tres cifras', { color: '#123' }],
    ['una dirección con mayúsculas o espacios', { loginSlug: 'Los Robles' }],
    ['una dirección de una letra', { loginSlug: 'a' }],
    ['una dirección que empieza con guion', { loginSlug: '-robles' }],
    ['una dirección reservada', { loginSlug: 'admin' }],
    ['un acento sin color principal', { accent: '#f2c14e' }],
    ['un campo que no existe', { logo: 'x' }],
  ])('rechaza %s', async (_name, body) => {
    expect((await save({ loginSlug: null, color: null, accent: null, ...body })).status).toBe(400);
  });

  test('el color principal tiene que ser oscuro, para que se lea el texto claro encima', async () => {
    const res = await save({ color: '#f5e6c8', accent: null, loginSlug: slug });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/más oscuro/);
  });

  test('el acento tiene que distinguirse del color principal', async () => {
    const res = await save({ color: '#123a5c', accent: '#1a4a70', loginSlug: slug });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/acento/);
  });

  test('dos barrios no comparten la dirección de ingreso', async () => {
    const res = await save({ loginSlug: slug, color: null, accent: null }, 'adminB', barrioB);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Esa dirección ya la usa otro barrio. Elegí otra.');
  });

  test.each(['staffA', 'guardA', 'adminB'])('%s no cambia la marca del barrio A', async (who) => {
    expect((await save({ color: '#000000' }, who)).status).toBe(403);
    expect((await api().get(brand()).set(as(who))).status).toBe(403);
  });

  test('soporte también la cambia', async () => {
    expect((await save({ loginSlug: slug, color: '#123a5c', accent: '#f2c14e' }, 'support')).status).toBe(200);
  });

  describe('logo', () => {
    const upload = (body: Record<string, unknown>, who = 'adminA') =>
      api().post(`${brand()}/logo`).set(as(who)).send(body);

    test('la administración sube el logo en PNG; se audita y cualquiera del barrio lo ve', async () => {
      const res = await upload({ dataUrl: dataUrl(png(400, 200)) });
      expect(res.status).toBe(201);
      expect(res.body.logo).toMatchObject({ version: expect.any(Number), width: 400, height: 200 });
      expect((await auditOf('community.logo_upload')).at(-1)?.detail).toEqual({ replacedLogo: false });

      const image = await api().get(`${brand()}/logo`).set(as('guardA')).expect(200);
      expect(image.headers['content-type']).toBe('image/png');
      expect(image.headers['cache-control']).toBe('private, max-age=3600');
      expect(Buffer.compare(image.body, png(400, 200))).toBe(0);
      expect((await api().get(`${brand()}/logo`).set(as('adminB'))).status).toBe(403);

      const list = await api().get('/communities').set(as('guardA')).expect(200);
      expect(list.body.find((c: { id: string }) => c.id === barrioA).brand.logoVersion).toBe(res.body.logo.version);
    });

    test('cambiar el logo lo reemplaza y cambia la versión', async () => {
      const first = (await api().get(brand()).set(as('adminA')).expect(200)).body.logo.version;
      const res = await upload({ dataUrl: dataUrl(png(300, 300)) });
      expect(res.status).toBe(201);
      expect(res.body.logo.version).not.toBe(first);
      expect((await auditOf('community.logo_upload')).at(-1)?.detail).toEqual({ replacedLogo: true });
    });

    test.each([
      ['un JPEG', dataUrl(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg')],
      ['algo que dice PNG y no es', dataUrl(Buffer.from('<svg></svg>'))],
      ['un logo muy chico', dataUrl(png(40, 40))],
      ['un logo enorme', dataUrl(png(3000, 1000))],
      ['un archivo de más de 300 KB', dataUrl(png(500, 500, 310_000))],
    ])('rechaza %s', async (_name, value) => {
      expect((await upload({ dataUrl: value })).status).toBe(400);
    });

    test('el personal y la guardia no lo suben', async () => {
      expect((await upload({ dataUrl: dataUrl(png(300, 300)) }, 'staffA')).status).toBe(403);
      expect((await upload({ dataUrl: dataUrl(png(300, 300)) }, 'guardA')).status).toBe(403);
    });
  });

  describe('pantalla de ingreso del barrio, sin sesión', () => {
    test('devuelve solo el nombre, los colores y la versión del logo', async () => {
      const res = await api().get(`/public/brand/${slug}`).expect(200);
      expect(res.body).toEqual({
        name: 'Los Robles con Marca',
        color: '#123a5c',
        accent: '#f2c14e',
        logoVersion: expect.any(Number),
      });
      const image = await api().get(`/public/brand/${slug}/logo`).expect(200);
      expect(image.headers['content-type']).toBe('image/png');
    });

    test('una dirección que no existe es 404', async () => {
      expect((await api().get('/public/brand/no-existe-este-barrio')).status).toBe(404);
      expect((await api().get('/public/brand/no-existe-este-barrio/logo')).status).toBe(404);
      expect((await api().get('/public/brand/MAL%20ESCRITA')).status).toBe(404);
    });

    test('quitar el logo lo borra; quitar la dirección apaga la pantalla de ingreso', async () => {
      await api().delete(`${brand()}/logo`).set(as('adminA')).expect(200);
      expect((await auditOf('community.logo_remove')).length).toBe(1);
      expect((await api().get(`/public/brand/${slug}`).expect(200)).body.logoVersion).toBeNull();
      expect((await api().get(`/public/brand/${slug}/logo`)).status).toBe(404);
      expect((await api().delete(`${brand()}/logo`).set(as('adminA'))).status).toBe(404);

      await save({ loginSlug: null, color: '#123a5c', accent: '#f2c14e' }).expect(200);
      expect((await api().get(`/public/brand/${slug}`)).status).toBe(404);
    });
  });
});
