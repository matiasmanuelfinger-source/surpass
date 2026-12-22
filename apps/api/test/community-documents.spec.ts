import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

type Body = Record<string, unknown>;
interface Doc {
  id: string;
  title: string;
  category: string;
  audience: string;
  description: string | null;
  fileName: string | null;
  contentType: string;
  size: number;
  uploadedBy: string;
  state: 'active' | 'withdrawn';
  withdrawnReason?: string | null;
}

/**
 * Documentos del barrio: reglamento, formularios, actas de asamblea. La administración los carga
 * (PDF o foto) y elige para quién son; los vecinos, el personal y la guardia leen los suyos. No se
 * editan ni se borran: uno viejo se retira con motivo.
 */
describe('documentos del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const pdf = `data:application/pdf;base64,${PDF.toString('base64')}`;
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const jpeg = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (b = barrioA) => `/communities/${b}/documents`;
  const upload = (who: string, body: Body = {}, b = barrioA) =>
    api()
      .post(base(b))
      .set(as(who))
      .send({ title: 'Reglamento interno', category: 'rules', audience: 'all', file: pdf, fileName: 'reglamento.pdf', ...body });
  const uploaded = async (body: Body = {}, who = 'adminA') => {
    const res = await upload(who, body);
    expect(res.status).toBe(201);
    return res.body as Doc;
  };
  const list = async (who: string, b = barrioA) => (await api().get(base(b)).set(as(who)).expect(200)).body as Doc[];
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
    barrioA = await createCommunity(db, { name: 'Barrio de los Papeles' });
    barrioB = await createCommunity(db);
    const roles: [string, Parameters<typeof createUser>[1]][] = [
      ['adminA', { role: 'community_admin', communityId: barrioA }],
      ['staffA', { role: 'community_staff', communityId: barrioA }],
      ['ownerA', { role: 'owner', communityId: barrioA }],
      ['tenantA', { role: 'tenant', communityId: barrioA }],
      ['guardA', { role: 'guard', communityId: barrioA }],
      ['chiefA', { role: 'security_chief', communityId: barrioA }],
      ['maintA', { role: 'maintenance', communityId: barrioA }],
      ['adminB', { role: 'community_admin', communityId: barrioB }],
      ['ownerB', { role: 'owner', communityId: barrioB }],
    ];
    for (const [name, spec] of roles) {
      users[name] = await createUser(db, spec);
      tokens[name] = await login(app, users[name]);
    }
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('cargar', () => {
    test('la administración carga un PDF y queda en la auditoría', async () => {
      const doc = await uploaded({ description: '  Versión aprobada en la asamblea de marzo ' });
      expect(doc).toMatchObject({
        title: 'Reglamento interno',
        category: 'rules',
        audience: 'all',
        description: 'Versión aprobada en la asamblea de marzo',
        fileName: 'reglamento.pdf',
        contentType: 'application/pdf',
        size: PDF.length,
        uploadedBy: expect.any(String),
        state: 'active',
      });
      expect((await auditOf('document.upload')).at(-1)?.detail).toMatchObject({
        documentId: doc.id,
        name: 'Reglamento interno',
        kind: 'rules',
      });
    });

    test('el personal de la administración también carga, y una foto también sirve', async () => {
      const doc = await uploaded({ title: 'Formulario de mudanza', category: 'form', file: jpeg, fileName: null }, 'staffA');
      expect(doc).toMatchObject({ contentType: 'image/jpeg', fileName: null });
    });

    test.each(['ownerA', 'guardA', 'chiefA', 'maintA'])('%s no carga documentos', async (who) => {
      await upload(who).expect(403);
    });

    test('la administración de otro barrio no carga en este', async () => {
      await upload('adminB').expect(403);
    });

    test('solo PDF o foto: se mira el contenido, no lo que dice el encabezado', async () => {
      const fake = `data:application/pdf;base64,${Buffer.from('<html>hola</html>').toString('base64')}`;
      const res = await upload('adminA', { file: fake });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field: 'file', message: 'Subí un PDF o una foto.' }]);
      const word = `data:application/msword;base64,${PDF.toString('base64')}`;
      await upload('adminA', { file: word }).expect(400);
    });

    test('hasta 2 MB', async () => {
      const big = Buffer.concat([PDF, Buffer.alloc(2_000_001 - PDF.length, 0x20)]);
      const res = await upload('adminA', { file: `data:application/pdf;base64,${big.toString('base64')}` });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/más de 2 MB/);
    });

    test('pide título, tipo y para quién es', async () => {
      const res = await upload('adminA', { title: '  ', category: 'secret', audience: 'everybody' });
      expect(res.status).toBe(400);
      const fields = (res.body.errors as { field: string }[]).map((e) => e.field).sort();
      expect(fields).toEqual(['audience', 'category', 'title']);
    });
  });

  describe('leer', () => {
    let forAll: Doc;
    let forResidents: Doc;
    let forStaff: Doc;
    beforeAll(async () => {
      forAll = await uploaded({ title: 'Reglamento de convivencia', audience: 'all' });
      forResidents = await uploaded({ title: 'Acta de la asamblea', category: 'meeting_minutes', audience: 'residents' });
      forStaff = await uploaded({ title: 'Protocolo de la guardia', category: 'other', audience: 'staff' });
    });
    const ids = (docs: Doc[]) => docs.map((d) => d.id);

    test('el vecino ve los de todos y los de vecinos, no los del personal', async () => {
      for (const who of ['ownerA', 'tenantA']) {
        const docs = ids(await list(who));
        expect(docs).toEqual(expect.arrayContaining([forAll.id, forResidents.id]));
        expect(docs).not.toContain(forStaff.id);
      }
    });

    test('la guardia, el jefe de seguridad y la intendencia ven los de todos y los del personal', async () => {
      for (const who of ['guardA', 'chiefA', 'maintA']) {
        const docs = ids(await list(who));
        expect(docs).toEqual(expect.arrayContaining([forAll.id, forStaff.id]));
        expect(docs).not.toContain(forResidents.id);
      }
    });

    test('la administración ve todos', async () => {
      expect(ids(await list('staffA'))).toEqual(expect.arrayContaining([forAll.id, forResidents.id, forStaff.id]));
    });

    test('la lista no trae el archivo; el archivo se baja aparte, sin guardar copia', async () => {
      const [doc] = (await list('ownerA')).filter((d) => d.id === forAll.id);
      expect(doc).not.toHaveProperty('content');
      const file = await api()
        .get(`${base()}/${forAll.id}/file`)
        .set(as('ownerA'))
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(file.headers['content-disposition']).toMatch(/^inline; filename="reglamento\.pdf"/);
      expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    });

    test('nadie baja un documento que no es para él', async () => {
      await api().get(`${base()}/${forStaff.id}/file`).set(as('ownerA')).expect(404);
      await api().get(`${base()}/${forResidents.id}/file`).set(as('guardA')).expect(404);
    });

    test('otro barrio no los ve', async () => {
      expect(ids(await list('ownerB', barrioB))).not.toContain(forAll.id);
      await api().get(`${base(barrioB)}/${forAll.id}/file`).set(as('ownerB')).expect(404);
      await api().get(base()).set(as('ownerB')).expect(403);
    });

    test('sin sesión no se ve nada', async () => {
      await api().get(base()).expect(401);
      await api().get(`${base()}/${forAll.id}/file`).expect(401);
    });
  });

  describe('retirar', () => {
    test('la administración lo retira con motivo: los demás dejan de verlo y ella lo sigue viendo como retirado', async () => {
      const doc = await uploaded({ title: 'Reglamento viejo' });
      const res = await api()
        .post(`${base()}/${doc.id}/withdraw`)
        .set(as('adminA'))
        .send({ reason: 'Lo reemplaza el de 2027.' })
        .expect(201);
      expect(res.body).toMatchObject({ state: 'withdrawn', withdrawnReason: 'Lo reemplaza el de 2027.' });
      expect((await list('ownerA')).map((d) => d.id)).not.toContain(doc.id);
      await api().get(`${base()}/${doc.id}/file`).set(as('ownerA')).expect(404);
      expect((await list('adminA')).find((d) => d.id === doc.id)).toMatchObject({ state: 'withdrawn' });
      await api().get(`${base()}/${doc.id}/file`).set(as('adminA')).expect(200);
      expect((await auditOf('document.withdraw')).at(-1)?.detail).toMatchObject({ documentId: doc.id, reason: 'Lo reemplaza el de 2027.' });
    });

    test('pide motivo y se retira una sola vez', async () => {
      const doc = await uploaded();
      await api().post(`${base()}/${doc.id}/withdraw`).set(as('adminA')).send({ reason: ' ' }).expect(400);
      await api().post(`${base()}/${doc.id}/withdraw`).set(as('adminA')).send({ reason: 'Error.' }).expect(201);
      const again = await api().post(`${base()}/${doc.id}/withdraw`).set(as('adminA')).send({ reason: 'Otra vez.' });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese documento ya estaba retirado.');
    });

    test('solo la administración lo retira', async () => {
      const doc = await uploaded();
      await api().post(`${base()}/${doc.id}/withdraw`).set(as('guardA')).send({ reason: 'No.' }).expect(403);
      await api().post(`${base(barrioB)}/${doc.id}/withdraw`).set(as('adminB')).send({ reason: 'No.' }).expect(404);
    });
  });

  test('un documento no se edita ni se borra, ni con la conexión de la API', async () => {
    const doc = await uploaded();
    await expect(
      db.withCommunity(barrioA, (tx) => tx.query("update community_documents set title = 'Otro' where id = $1", [doc.id])),
    ).rejects.toThrow();
    await expect(
      db.withCommunity(barrioA, (tx) => tx.query('delete from community_documents where id = $1', [doc.id])),
    ).rejects.toThrow();
  });
});
