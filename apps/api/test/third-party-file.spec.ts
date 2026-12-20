import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/**
 * Ficha de terceros (empleados, proveedores, contratistas del padrón), como la de OpenKey: la
 * tarea, la empresa y el CUIT; los papeles que pide el barrio en PDF o foto (antecedentes,
 * licencia, monotributo), todos guardados; y notas de comportamiento con semáforo que la guardia
 * ve al llegar la persona.
 */
describe('ficha de terceros', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf12: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(36_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  const pdf = `data:application/pdf;base64,${PDF.toString('base64')}`;
  const jpeg = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

  const newProvider = async (name = 'Proveedor ' + unique('p')) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrioA, name, dni()],
    );
    await sql(barrioA, "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'provider')", [
      barrioA,
      uf12,
      person.id,
    ]);
    return { id: person.id, name };
  };
  const binary = (res: request.Test) =>
    res.buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    uf12 = (await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, '12']))[0].id;
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      patrolA: await createUser(db, { role: 'patrol_guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('tarea, empresa y CUIT', () => {
    test('la administración los carga en la corrección de la persona y la ficha los devuelve', async () => {
      const p = await newProvider();
      const res = await api()
        .patch(`${base()}/persons/${p.id}`)
        .set(as('adminA'))
        .send({ trade: 'gardener', company: 'Jardines del Sur SRL', taxId: '30-71234567-9' })
        .expect(200);
      expect(res.body).toMatchObject({ trade: 'gardener', company: 'Jardines del Sur SRL', taxId: '30712345679' });
      const read = await api().get(`${base()}/persons/${p.id}`).set(as('guardA')).expect(200);
      expect(read.body).toMatchObject({ trade: 'gardener', company: 'Jardines del Sur SRL', taxId: '30712345679' });
    });

    test('una tarea que no está en la lista no se acepta', async () => {
      const p = await newProvider();
      const res = await api().patch(`${base()}/persons/${p.id}`).set(as('adminA')).send({ trade: 'astronauta' });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].field).toBe('trade');
    });

    test('un CUIT tiene 11 números', async () => {
      const p = await newProvider();
      const res = await api().patch(`${base()}/persons/${p.id}`).set(as('adminA')).send({ taxId: '20-123' });
      expect(res.status).toBe(400);
      expect(res.body.errors[0]).toEqual({ field: 'taxId', message: 'El CUIT tiene 11 números' });
    });

    test('vaciar la tarea la borra', async () => {
      const p = await newProvider();
      await api().patch(`${base()}/persons/${p.id}`).set(as('adminA')).send({ trade: 'plumber' }).expect(200);
      const res = await api().patch(`${base()}/persons/${p.id}`).set(as('adminA')).send({ trade: '' }).expect(200);
      expect(res.body.trade).toBeNull();
    });

    test('la guardia no los cambia', async () => {
      const p = await newProvider();
      await api().patch(`${base()}/persons/${p.id}`).set(as('guardA')).send({ trade: 'plumber' }).expect(403);
    });
  });

  describe('papeles: antecedentes, licencia y monotributo', () => {
    const path = (personId: string, barrio = barrioA) => `${base(barrio)}/persons/${personId}/documents`;

    test('la administración carga el certificado de antecedentes en PDF con su fecha de emisión', async () => {
      const p = await newProvider();
      const res = await api()
        .post(path(p.id))
        .set(as('adminA'))
        .send({ kind: 'background_check', issuedOn: addDays(today, -20), file: pdf, fileName: 'antecedentes.pdf' })
        .expect(201);
      expect(res.body).toMatchObject({
        kind: 'background_check',
        issuedOn: addDays(today, -20),
        validUntil: null,
        fileName: 'antecedentes.pdf',
        contentType: 'application/pdf',
        uploadedBy: expect.any(String),
      });
    });

    test('también una foto, y el personal de la administración', async () => {
      const p = await newProvider();
      await api()
        .post(path(p.id))
        .set(as('staffA'))
        .send({ kind: 'background_check', issuedOn: today, file: jpeg })
        .expect(201);
    });

    test('el certificado pide fecha de emisión; la licencia y el monotributo, vencimiento', async () => {
      const p = await newProvider();
      const noIssue = await api().post(path(p.id)).set(as('adminA')).send({ kind: 'background_check', file: pdf });
      expect(noIssue.status).toBe(400);
      expect(noIssue.body.errors[0]).toEqual({ field: 'issuedOn', message: 'Cargá la fecha en que se emitió el certificado' });
      const noUntil = await api().post(path(p.id)).set(as('adminA')).send({ kind: 'driver_license', file: pdf });
      expect(noUntil.status).toBe(400);
      expect(noUntil.body.errors[0]).toEqual({ field: 'validUntil', message: 'Cargá hasta cuándo vale' });
    });

    test('un certificado con fecha futura no se acepta', async () => {
      const p = await newProvider();
      const res = await api()
        .post(path(p.id))
        .set(as('adminA'))
        .send({ kind: 'background_check', issuedOn: addDays(today, 2), file: pdf });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].field).toBe('issuedOn');
    });

    test('un archivo que no es PDF ni JPEG no se acepta, aunque lo diga el encabezado', async () => {
      const p = await newProvider();
      const fake = `data:application/pdf;base64,${Buffer.from('hola').toString('base64')}`;
      const res = await api()
        .post(path(p.id))
        .set(as('adminA'))
        .send({ kind: 'monotributo', validUntil: addDays(today, 30), file: fake });
      expect(res.status).toBe(400);
      expect(res.body.errors[0]).toEqual({ field: 'file', message: 'Subí un PDF o una foto.' });
    });

    test('se guardan todos, vencidos y vigentes, y la ficha dice el último de cada uno', async () => {
      const p = await newProvider();
      const send = (body: Body) => api().post(path(p.id)).set(as('adminA')).send({ file: pdf, ...body }).expect(201);
      await send({ kind: 'background_check', issuedOn: addDays(today, -400) });
      await send({ kind: 'background_check', issuedOn: addDays(today, -10) });
      await send({ kind: 'driver_license', validUntil: addDays(today, -1) });
      await send({ kind: 'monotributo', validUntil: addDays(today, 90) });
      const list = await api().get(path(p.id)).set(as('guardA')).expect(200);
      expect(list.body).toHaveLength(4);
      expect(list.body.map((d: Body) => d.state)).toEqual(expect.arrayContaining(['expired', 'valid']));
      const person = await api().get(`${base()}/persons/${p.id}`).set(as('adminA')).expect(200);
      expect(person.body.papers).toEqual({
        backgroundCheckOn: addDays(today, -10),
        driverLicenseUntil: addDays(today, -1),
        monotributoUntil: addDays(today, 90),
      });
    });

    test('el archivo se baja tal cual y sin guardarse en el navegador', async () => {
      const p = await newProvider();
      const doc = await api()
        .post(path(p.id))
        .set(as('adminA'))
        .send({ kind: 'background_check', issuedOn: today, file: pdf, fileName: 'cert "raro".pdf' })
        .expect(201);
      const res = await binary(api().get(`${base()}/person-documents/${doc.body.id}/file`).set(as('guardA'))).expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['content-disposition']).toBe('inline; filename="cert raro.pdf"');
      expect(Buffer.compare(res.body as Buffer, PDF)).toBe(0);
    });

    test('la guardia los ve pero no los carga; un vecino ni los ve', async () => {
      const p = await newProvider();
      await api()
        .post(path(p.id))
        .set(as('guardA'))
        .send({ kind: 'background_check', issuedOn: today, file: pdf })
        .expect(403);
      await api().get(path(p.id)).set(as('ownerA')).expect(403);
    });

    test('desde otro barrio no se ven ni se cargan', async () => {
      const p = await newProvider();
      await api().get(path(p.id, barrioB)).set(as('adminB')).expect(404);
      await api()
        .post(path(p.id, barrioB))
        .set(as('adminB'))
        .send({ kind: 'background_check', issuedOn: today, file: pdf })
        .expect(404);
    });

    test('un papel cargado no se cambia ni se borra en la base', async () => {
      const p = await newProvider();
      await api().post(path(p.id)).set(as('adminA')).send({ kind: 'monotributo', validUntil: today, file: pdf }).expect(201);
      await expect(sql(barrioA, "update person_documents set valid_until = '2099-01-01' where person_id = $1", [p.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from person_documents where person_id = $1', [p.id])).rejects.toThrow();
    });

    test('la carga queda en la auditoría', async () => {
      const p = await newProvider();
      const doc = await api()
        .post(path(p.id))
        .set(as('adminA'))
        .send({ kind: 'background_check', issuedOn: today, file: pdf })
        .expect(201);
      const [entry] = await sql<{ detail: Body }>(
        barrioA,
        "select detail from audit_log where action = 'person.document_upload' and entity_id = $1",
        [p.id],
      );
      expect(entry.detail).toEqual({ documentId: doc.body.id, kind: 'background_check', issuedOn: today, validUntil: null });
    });
  });

  describe('comportamiento con semáforo', () => {
    const path = (personId: string, barrio = barrioA) => `${base(barrio)}/persons/${personId}/notes`;

    test('la guardia anota cómo se portó y queda con su nombre', async () => {
      const p = await newProvider();
      const res = await api()
        .post(path(p.id))
        .set(as('guardA'))
        .send({ rating: 'fair', note: 'Discutió con la guardia por la demora' })
        .expect(201);
      expect(res.body).toMatchObject({
        rating: 'fair',
        note: 'Discutió con la guardia por la demora',
        authorName: expect.any(String),
      });
    });

    test('también la administración y el jefe de seguridad; el rondín y los vecinos no', async () => {
      const p = await newProvider();
      await api().post(path(p.id)).set(as('adminA')).send({ rating: 'good', note: 'Muy prolijo' }).expect(201);
      await api().post(path(p.id)).set(as('chiefA')).send({ rating: 'good', note: 'Sin problemas' }).expect(201);
      await api().post(path(p.id)).set(as('patrolA')).send({ rating: 'bad', note: 'x' }).expect(403);
      await api().post(path(p.id)).set(as('ownerA')).send({ rating: 'bad', note: 'x' }).expect(403);
      await api().get(path(p.id)).set(as('ownerA')).expect(403);
    });

    test('la nota pide texto y un semáforo válido', async () => {
      const p = await newProvider();
      const empty = await api().post(path(p.id)).set(as('guardA')).send({ rating: 'good', note: '  ' });
      expect(empty.status).toBe(400);
      expect(empty.body.errors[0]).toEqual({ field: 'note', message: 'Contá qué pasó' });
      const rating = await api().post(path(p.id)).set(as('guardA')).send({ rating: 'excelente', note: 'ok' });
      expect(rating.status).toBe(400);
      expect(rating.body.errors[0].field).toBe('rating');
    });

    test('el semáforo de hoy es el de la última nota, y las notas se leen de la más nueva a la más vieja', async () => {
      const p = await newProvider();
      await api().post(path(p.id)).set(as('adminA')).send({ rating: 'good', note: 'Primera' }).expect(201);
      await api().post(path(p.id)).set(as('guardA')).send({ rating: 'bad', note: 'Segunda' }).expect(201);
      const list = await api().get(path(p.id)).set(as('guardA')).expect(200);
      expect(list.body.map((n: Body) => n.note)).toEqual(['Segunda', 'Primera']);
      const person = await api().get(`${base()}/persons/${p.id}`).set(as('adminA')).expect(200);
      expect(person.body.behavior).toMatchObject({ rating: 'bad', note: 'Segunda', count: 2 });
    });

    test('sin notas no hay semáforo', async () => {
      const p = await newProvider();
      const person = await api().get(`${base()}/persons/${p.id}`).set(as('adminA')).expect(200);
      expect(person.body.behavior).toBeNull();
    });

    test('una nota no se cambia ni se borra en la base', async () => {
      const p = await newProvider();
      await api().post(path(p.id)).set(as('guardA')).send({ rating: 'bad', note: 'Algo' }).expect(201);
      await expect(sql(barrioA, "update person_notes set rating = 'good' where person_id = $1", [p.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from person_notes where person_id = $1', [p.id])).rejects.toThrow();
    });

    test('la nota queda en la auditoría con el semáforo y sin el texto', async () => {
      const p = await newProvider();
      await api().post(path(p.id)).set(as('guardA')).send({ rating: 'bad', note: 'Privado' }).expect(201);
      const [entry] = await sql<{ detail: Body }>(
        barrioA,
        "select detail from audit_log where action = 'person.note' and entity_id = $1",
        [p.id],
      );
      expect(entry.detail).toEqual({ rating: 'bad' });
    });

    test('desde otro barrio no se anota', async () => {
      const p = await newProvider();
      await api().post(path(p.id, barrioB)).set(as('adminB')).send({ rating: 'bad', note: 'x' }).expect(404);
    });
  });

  describe('lo que ve la guardia al buscar', () => {
    test('la búsqueda del puesto trae tarea, empresa, semáforo y papeles', async () => {
      const p = await newProvider('Ramón Cortacésped ' + unique('r'));
      await api().patch(`${base()}/persons/${p.id}`).set(as('adminA')).send({ trade: 'gardener', company: 'Verde SA' }).expect(200);
      await api().post(`${base()}/persons/${p.id}/notes`).set(as('guardA')).send({ rating: 'bad', note: 'Entró sin avisar' }).expect(201);
      await api()
        .post(`${base()}/persons/${p.id}/documents`)
        .set(as('adminA'))
        .send({ kind: 'background_check', issuedOn: addDays(today, -5), file: pdf })
        .expect(201);
      const res = await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query: p.name }).expect(200);
      expect(res.body.persons[0]).toMatchObject({
        personId: p.id,
        trade: 'gardener',
        company: 'Verde SA',
        behavior: { rating: 'bad', note: 'Entró sin avisar', count: 1 },
        papers: { backgroundCheckOn: addDays(today, -5), driverLicenseUntil: null, monotributoUntil: null },
      });
    });
  });

  describe('personas unidas', () => {
    test('la que queda se lleva la tarea y las notas y papeles de la duplicada', async () => {
      const keep = await newProvider();
      const [dup] = await sql(
        barrioA,
        "insert into persons (community_id, full_name, trade, company) values ($1, $2, 'electrician', 'Luz SRL') returning id",
        [barrioA, 'Duplicado ' + unique('d')],
      );
      await api().post(`${base()}/persons/${dup.id}/notes`).set(as('guardA')).send({ rating: 'fair', note: 'Nota vieja' }).expect(201);
      await api()
        .post(`${base()}/persons/${dup.id}/documents`)
        .set(as('adminA'))
        .send({ kind: 'driver_license', validUntil: addDays(today, 100), file: pdf })
        .expect(201);
      await api().post(`${base()}/persons/${keep.id}/merge`).set(as('adminA')).send({ duplicateId: dup.id }).expect(201);
      const person = await api().get(`${base()}/persons/${keep.id}`).set(as('adminA')).expect(200);
      expect(person.body).toMatchObject({
        trade: 'electrician',
        company: 'Luz SRL',
        behavior: { rating: 'fair', count: 1 },
        papers: { driverLicenseUntil: addDays(today, 100) },
      });
      const notes = await api().get(`${base()}/persons/${keep.id}/notes`).set(as('guardA')).expect(200);
      expect(notes.body).toHaveLength(1);
      const docs = await api().get(`${base()}/persons/${keep.id}/documents`).set(as('guardA')).expect(200);
      expect(docs.body).toHaveLength(1);
    });
  });
});
