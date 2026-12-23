import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Adjunto del comunicado: un PDF o una foto (JPEG) de hasta 2 MB, que se carga al publicarlo y no
 * se cambia, como el comunicado. Lo bajan los vecinos que lo pueden leer y la administración, solo
 * por la API y sin guardarse en el navegador.
 */
describe('comunicados con adjunto', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}/announcements`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'latin1');
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  const pdf = `data:application/pdf;base64,${PDF.toString('base64')}`;
  const jpeg = `data:image/jpeg;base64,${JPEG.toString('base64')}`;
  const NOTICE = { title: 'Asamblea del sábado', body: 'Va el orden del día adjunto.' };

  const publish = (who: string, body: Record<string, unknown>, barrio = barrioA) =>
    api().post(base(barrio)).set(as(who)).send(body);
  const attachment = (who: string, id: string, barrio = barrioA) =>
    api().get(`${base(barrio)}/${id}/attachment`).set(as(who)).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ana: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const [{ id: lot }] = await sql(barrioA, `insert into lots (community_id, code) values ($1, '12') returning id`, [barrioA]);
    const [{ id: person }] = await sql(
      barrioA,
      `insert into persons (community_id, full_name, user_id) values ($1, 'Ana Gómez', $2) returning id`,
      [barrioA, users.ana.id],
    );
    await sql(barrioA, `insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner') returning id`, [
      barrioA,
      lot,
      person,
    ]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('se publica con un PDF y el vecino lo ve en la lista y lo baja', async () => {
    const res = await publish('adminA', { ...NOTICE, file: pdf, fileName: 'Orden del día.pdf' });
    expect(res.status).toBe(201);
    expect(res.body.attachment).toEqual({ fileName: 'Orden del día.pdf', contentType: 'application/pdf', size: PDF.length });
    const feed = await api().get(base()).set(as('ana')).expect(200);
    expect(feed.body.announcements.find((a: { id: string }) => a.id === res.body.id).attachment).toEqual({
      fileName: 'Orden del día.pdf',
      contentType: 'application/pdf',
      size: PDF.length,
    });
    const file = await attachment('ana', res.body.id).expect(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['cache-control']).toBe('private, no-store');
    expect(file.headers['content-disposition']).toContain("filename*=UTF-8''Orden%20del%20d%C3%ADa.pdf");
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    // La administración también lo baja.
    expect((await attachment('adminA', res.body.id)).status).toBe(200);
  });

  test('una foto también sirve, y sin nombre de archivo baja con el título', async () => {
    const res = await publish('adminA', { ...NOTICE, title: 'Plano del corte', file: jpeg });
    expect(res.status).toBe(201);
    const file = await attachment('ana', res.body.id).expect(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['content-disposition']).toContain('filename="Plano del corte.jpg"');
  });

  test('sin adjunto, el comunicado lo dice y no hay nada para bajar', async () => {
    const res = await publish('adminA', NOTICE).expect(201);
    expect(res.body.attachment).toBeNull();
    expect((await attachment('ana', res.body.id)).status).toBe(404);
  });

  test('solo PDF o JPEG de verdad, de hasta 2 MB', async () => {
    const fake = `data:application/pdf;base64,${Buffer.from('no soy un pdf').toString('base64')}`;
    expect((await publish('adminA', { ...NOTICE, file: fake })).status).toBe(400);
    const png = `data:image/png;base64,${Buffer.from('x').toString('base64')}`;
    expect((await publish('adminA', { ...NOTICE, file: png })).status).toBe(400);
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(2_000_001)]);
    expect((await publish('adminA', { ...NOTICE, file: `data:application/pdf;base64,${big.toString('base64')}` })).status).toBe(400);
    expect((await publish('adminA', { ...NOTICE, fileName: 'sin archivo.pdf' })).status).toBe(400);
  });

  test('el adjunto de uno programado o retirado no lo baja el vecino; la administración sí', async () => {
    const later = await publish('adminA', {
      ...NOTICE,
      file: pdf,
      publishAt: new Date(Date.now() + 86_400_000).toISOString(),
    }).expect(201);
    expect((await attachment('ana', later.body.id)).status).toBe(404);
    expect((await attachment('adminA', later.body.id)).status).toBe(200);
    const gone = await publish('adminA', { ...NOTICE, file: pdf }).expect(201);
    await api().post(`${base()}/${gone.body.id}/withdraw`).set(as('adminA')).expect(200);
    expect((await attachment('ana', gone.body.id)).status).toBe(404);
    expect((await attachment('adminA', gone.body.id)).status).toBe(200);
  });

  test('la guardia y otro barrio no lo bajan', async () => {
    const res = await publish('adminA', { ...NOTICE, file: pdf }).expect(201);
    expect((await attachment('guardA', res.body.id)).status).toBe(403);
    expect((await attachment('adminB', res.body.id)).status).toBe(403);
    expect((await attachment('adminB', res.body.id, barrioB)).status).toBe(404);
  });

  test('queda en la auditoría que se publicó con adjunto, y el adjunto no se cambia', async () => {
    const res = await publish('adminA', { ...NOTICE, file: pdf, fileName: 'Acta.pdf' }).expect(201);
    const audit = await sql<{ detail: Record<string, unknown> }>(
      barrioA,
      `select detail from audit_log where action = 'announcement.create' and entity_id = $1`,
      [res.body.id],
    );
    expect(audit).toEqual([{ detail: { scheduled: false, attachment: 'Acta.pdf' } }]);
    await expect(
      sql(barrioA, `update announcement_attachments set file_name = 'otro.pdf' where announcement_id = $1`, [res.body.id]),
    ).rejects.toThrow();
  });
});
