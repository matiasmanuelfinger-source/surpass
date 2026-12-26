import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/**
 * Seguros y ART con su archivo: la administración carga el PDF o la foto de la póliza de un obrero
 * o de un empleado o proveedor del padrón, con su vencimiento. Todo lo cargado queda guardado,
 * vencido o vigente, y no se borra. Un seguro nuevo que vence después renueva el del obrero.
 */
describe('seguros y ART con archivo', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf30: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Body = Record<string, unknown>;
  type Doc = Body & { id: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(35_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  const pdf = `data:application/pdf;base64,${PDF.toString('base64')}`;
  const jpeg = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

  const newWorker = async () => {
    const work = await api()
      .post(`${base()}/works`)
      .set(as('adminA'))
      .send({
        lotId: uf30,
        description: 'Pileta',
        contractor: 'Piletas del Sur',
        managerName: 'Raúl Capataz',
        managerPhone: '11 5555-3030',
        validFrom: today,
        validUntil: addDays(today, 60),
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        timeFrom: '00:00',
        timeUntil: '23:59',
      })
      .expect(201);
    const worker = await api()
      .post(`${base()}/works/${work.body.id}/workers`)
      .set(as('adminA'))
      .send({ fullName: 'Obrero ' + unique('o'), documentNumber: dni(), insuranceUntil: addDays(today, 10) })
      .expect(201);
    return { workId: work.body.id as string, workerId: worker.body.id as string };
  };
  const workerPath = (w: { workId: string; workerId: string }, barrio = barrioA) =>
    `${base(barrio)}/works/${w.workId}/workers/${w.workerId}/insurance-documents`;
  const personPath = (personId: string, barrio = barrioA) => `${base(barrio)}/persons/${personId}/insurance-documents`;
  const upload = (who: string, path: string, body: Body) => api().post(path).set(as(who)).send(body);
  const docBody = (over: Body = {}): Body => ({
    file: pdf,
    fileName: 'poliza.pdf',
    insurer: 'Galicia Seguros',
    policyNumber: 'ART-123456',
    validUntil: addDays(today, 30),
    ...over,
  });
  const insuranceOf = async (workerId: string) =>
    (
      await sql<{ until: string }>(
        barrioA,
        "select to_char(insurance_until, 'YYYY-MM-DD') as until from work_workers where id = $1",
        [workerId],
      )
    )[0].until;
  const newEmployee = async () => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrioA, 'Empleado ' + unique('e'), dni()],
    );
    await sql(
      barrioA,
      "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'provider')",
      [barrioA, uf30, person.id],
    );
    return person.id;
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
    uf30 = (
      await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, '30'])
    )[0].id;
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('de un obrero', () => {
    test('la administración sube el PDF de la ART con aseguradora, póliza y vencimiento', async () => {
      const worker = await newWorker();
      const res = await upload('adminA', workerPath(worker), docBody());
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        insurer: 'Galicia Seguros',
        policyNumber: 'ART-123456',
        validUntil: addDays(today, 30),
        fileName: 'poliza.pdf',
        contentType: 'application/pdf',
        size: PDF.length,
        uploadedBy: 'Usuario de Prueba',
        uploadedAt: expect.any(String),
        state: 'valid',
        withdrawal: null,
      });
    });

    test('también una foto, y el administrativo también puede', async () => {
      const worker = await newWorker();
      const res = await upload('staffA', workerPath(worker), docBody({ file: jpeg, fileName: 'foto.jpg' }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ contentType: 'image/jpeg', size: JPEG.length });
    });

    test('un seguro que vence después renueva el del obrero', async () => {
      const worker = await newWorker();
      await upload('adminA', workerPath(worker), docBody({ validUntil: addDays(today, 200) })).expect(201);
      expect(await insuranceOf(worker.workerId)).toBe(addDays(today, 200));
    });

    test('uno vencido se guarda igual, figura vencido y no cambia el seguro del obrero', async () => {
      const worker = await newWorker();
      const res = await upload('adminA', workerPath(worker), docBody({ validUntil: addDays(today, -40) }));
      expect(res.status).toBe(201);
      expect(res.body.state).toBe('expired');
      expect(await insuranceOf(worker.workerId)).toBe(addDays(today, 10));
    });

    test('quedan todos, vencidos y vigentes, con el que vence más tarde primero', async () => {
      const worker = await newWorker();
      for (const days of [-300, 90, -30]) {
        await upload('adminA', workerPath(worker), docBody({ validUntil: addDays(today, days) })).expect(201);
      }
      const res = await api().get(workerPath(worker)).set(as('adminA'));
      expect(res.status).toBe(200);
      expect((res.body as Doc[]).map((d) => [d.validUntil, d.state])).toEqual([
        [addDays(today, 90), 'valid'],
        [addDays(today, -30), 'expired'],
        [addDays(today, -300), 'expired'],
      ]);
    });

    test('la lista de obras dice cuántos archivos tiene cada obrero', async () => {
      const worker = await newWorker();
      await upload('adminA', workerPath(worker), docBody()).expect(201);
      await upload('adminA', workerPath(worker), docBody({ file: jpeg })).expect(201);
      const works = (await api().get(`${base()}/works`).set(as('adminA')).expect(200)).body as (Body & {
        id: string;
        workers: (Body & { id: string })[];
      })[];
      const listed = works.find((w) => w.id === worker.workId)!.workers.find((k) => k.id === worker.workerId);
      expect(listed).toMatchObject({ insuranceDocuments: 2 });
    });

    test('el archivo se descarga tal cual se subió, sin guardarse en el navegador', async () => {
      const worker = await newWorker();
      const doc = await upload('adminA', workerPath(worker), docBody()).expect(201);
      const res = await binary(api().get(`${base()}/insurance-documents/${doc.body.id}/file`).set(as('adminA')));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['content-disposition']).toBe('inline; filename="poliza.pdf"');
      expect(Buffer.compare(res.body as Buffer, PDF)).toBe(0);
    });

    test('la guardia y los vecinos no suben ni ven los archivos de los obreros', async () => {
      const worker = await newWorker();
      const doc = await upload('adminA', workerPath(worker), docBody()).expect(201);
      for (const who of ['guardA', 'ownerA']) {
        await upload(who, workerPath(worker), docBody()).expect(403);
        await api().get(workerPath(worker)).set(as(who)).expect(403);
        await api().get(`${base()}/insurance-documents/${doc.body.id}/file`).set(as(who)).expect(403);
      }
    });

    test('otro barrio no lo encuentra', async () => {
      const worker = await newWorker();
      const doc = await upload('adminA', workerPath(worker), docBody()).expect(201);
      await api()
        .get(`${base(barrioB)}/insurance-documents/${doc.body.id}/file`)
        .set(as('adminB'))
        .expect(404);
      await upload('adminB', workerPath(worker, barrioB), docBody()).expect(404);
    });

    test('queda en la auditoría', async () => {
      const worker = await newWorker();
      const doc = await upload('adminA', workerPath(worker), docBody()).expect(201);
      const [row] = await sql<{ actor_user_id: string; detail: Body }>(
        barrioA,
        "select actor_user_id, detail from audit_log where action = 'insurance.upload' and detail->>'documentId' = $1",
        [doc.body.id],
      );
      expect(row).toEqual({
        actor_user_id: users.adminA.id,
        detail: {
          documentId: doc.body.id,
          workerId: worker.workerId,
          insurer: 'Galicia Seguros',
          validUntil: addDays(today, 30),
        },
      });
    });
  });

  describe('lo que no se acepta', () => {
    test.each([
      [
        'un archivo que no es PDF ni JPEG',
        { file: `data:application/pdf;base64,${Buffer.from('hola').toString('base64')}` },
        'file',
        'Subí un PDF o una foto.',
      ],
      [
        'un tipo que no es PDF ni foto',
        { file: `data:text/html;base64,${Buffer.from('<b>').toString('base64')}` },
        'file',
        'Subí un PDF o una foto.',
      ],
      ['sin vencimiento', { validUntil: undefined }, 'validUntil', 'Cargá hasta cuándo vale el seguro'],
    ])('%s', async (_name, over, field, message) => {
      const worker = await newWorker();
      const res = await upload('adminA', workerPath(worker), docBody(over));
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field, message }]);
    });

    test('un archivo de más de 2 MB', async () => {
      const worker = await newWorker();
      const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2_000_001, 0x20)]);
      const res = await upload(
        'adminA',
        workerPath(worker),
        docBody({ file: `data:application/pdf;base64,${big.toString('base64')}` }),
      );
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([
        { field: 'file', message: 'El archivo pesa más de 2 MB. Escanealo con menos calidad o sacale una foto.' },
      ]);
    });

    test('un archivo cargado no se cambia ni se borra', async () => {
      const worker = await newWorker();
      const doc = await upload('adminA', workerPath(worker), docBody()).expect(201);
      await expect(
        sql(barrioA, "update insurance_documents set insurer = 'Otra' where id = $1", [doc.body.id]),
      ).rejects.toThrow();
      await expect(sql(barrioA, 'delete from insurance_documents where id = $1', [doc.body.id])).rejects.toThrow();
    });
  });

  describe('de un empleado o proveedor del padrón', () => {
    test('la administración sube su seguro y la persona muestra hasta cuándo está cubierta', async () => {
      const personId = await newEmployee();
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, -5) })).expect(201);
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, 45), file: jpeg })).expect(201);
      const list = await api().get(personPath(personId)).set(as('adminA')).expect(200);
      expect((list.body as Doc[]).map((d) => d.state)).toEqual(['valid', 'expired']);
      const person = await api().get(`${base()}/persons/${personId}`).set(as('adminA')).expect(200);
      expect(person.body.insuranceUntil).toBe(addDays(today, 45));
    });

    test('la guardia ve sus seguros y los abre, pero no los carga', async () => {
      const personId = await newEmployee();
      const doc = await upload('adminA', personPath(personId), docBody()).expect(201);
      await api().get(personPath(personId)).set(as('guardA')).expect(200);
      expect(
        (await binary(api().get(`${base()}/insurance-documents/${doc.body.id}/file`).set(as('guardA')))).status,
      ).toBe(200);
      await upload('guardA', personPath(personId), docBody()).expect(403);
    });

    test('al buscarla, la guardia ve hasta cuándo tiene seguro', async () => {
      const personId = await newEmployee();
      const [person] = await sql<{ document_number: string }>(
        barrioA,
        'select document_number from persons where id = $1',
        [personId],
      );
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, -1) })).expect(201);
      const res = await api()
        .post(`${base()}/guard/lookup`)
        .set(as('guardA'))
        .send({ query: person.document_number })
        .expect(200);
      expect((res.body.persons as Body[]).find((p) => p.personId === personId)).toMatchObject({
        insuranceUntil: addDays(today, -1),
      });
    });

    test('una persona sin seguros cargados no tiene vencimiento', async () => {
      const personId = await newEmployee();
      const person = await api().get(`${base()}/persons/${personId}`).set(as('adminA')).expect(200);
      expect(person.body.insuranceUntil).toBeNull();
      expect((await api().get(personPath(personId)).set(as('adminA')).expect(200)).body).toEqual([]);
    });

    test('queda en la auditoría a nombre de la persona', async () => {
      const personId = await newEmployee();
      const doc = await upload('adminA', personPath(personId), docBody()).expect(201);
      const [row] = await sql<{ detail: Body }>(
        barrioA,
        "select detail from audit_log where action = 'insurance.upload' and detail->>'documentId' = $1",
        [doc.body.id],
      );
      expect(row.detail).toMatchObject({ personId });
    });
  });

  describe('seguros por vencer', () => {
    type Expiring = Body & { kind: string; id: string; untilDate: string; expired: boolean; daysLeft: number };
    const expiring = async (who = 'adminA') =>
      (await api().get(`${base()}/insurance/expiring`).set(as(who)).expect(200)).body as Expiring[];
    const setWorkerInsurance = (workerId: string, until: string) =>
      sql(barrioA, 'update work_workers set insurance_until = $2 where id = $1', [workerId, until]);

    test('aparece el obrero con el seguro que vence en los próximos 15 días, con su obra y su UF', async () => {
      const worker = await newWorker();
      const found = (await expiring()).find((e) => e.id === worker.workerId);
      expect(found).toEqual({
        kind: 'worker',
        id: worker.workerId,
        workId: worker.workId,
        personId: null,
        fullName: expect.stringMatching(/^Obrero /),
        lots: [{ id: uf30, code: '30' }],
        workDescription: 'Pileta',
        linkKinds: [],
        untilDate: addDays(today, 10),
        expired: false,
        daysLeft: 10,
      });
    });

    test('el vencido va primero y dice que venció', async () => {
      const soon = await newWorker();
      const gone = await newWorker();
      await setWorkerInsurance(gone.workerId, addDays(today, -3));
      const list = await expiring();
      const ids = list.map((e) => e.id);
      expect(ids.indexOf(gone.workerId)).toBeLessThan(ids.indexOf(soon.workerId));
      expect(list.find((e) => e.id === gone.workerId)).toMatchObject({ expired: true, daysLeft: -3 });
      // Todos los vencidos antes que los que están por vencer, y cada grupo por fecha.
      const order = list.map((e) => e.untilDate);
      expect([...order].sort()).toEqual(order);
    });

    test('no aparecen un seguro con más de 15 días, un obrero quitado ni una obra terminada', async () => {
      const far = await newWorker();
      await setWorkerInsurance(far.workerId, addDays(today, 16));
      const removed = await newWorker();
      await api().post(`${base()}/works/${removed.workId}/workers/${removed.workerId}/remove`).set(as('adminA')).expect(201);
      const closed = await newWorker();
      await api()
        .post(`${base()}/works/${closed.workId}/close`)
        .set(as('adminA'))
        .send({ reason: 'Terminó la pileta' })
        .expect(201);
      const ids = (await expiring()).map((e) => e.id);
      expect(ids).not.toContain(far.workerId);
      expect(ids).not.toContain(removed.workerId);
      expect(ids).not.toContain(closed.workerId);
    });

    test('aparece el empleado del padrón cuyo último seguro vence pronto, y deja de aparecer al cargar uno nuevo', async () => {
      const personId = await newEmployee();
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, 5) })).expect(201);
      expect((await expiring()).find((e) => e.id === personId)).toEqual({
        kind: 'person',
        id: personId,
        workId: null,
        personId,
        fullName: expect.stringMatching(/^Empleado /),
        lots: [{ id: uf30, code: '30' }],
        workDescription: null,
        linkKinds: ['provider'],
        untilDate: addDays(today, 5),
        expired: false,
        daysLeft: 5,
      });
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, 90) })).expect(201);
      expect((await expiring()).map((e) => e.id)).not.toContain(personId);
    });

    test('quien ya no figura en ninguna UF no aparece, aunque su seguro esté vencido', async () => {
      const personId = await newEmployee();
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, -40) })).expect(201);
      expect((await expiring()).find((e) => e.id === personId)).toMatchObject({ expired: true, daysLeft: -40 });
      await sql(barrioA, "update lot_links set valid_until = $2 where person_id = $1", [personId, addDays(today, -1)]);
      expect((await expiring()).map((e) => e.id)).not.toContain(personId);
    });

    test.each(['guardA', 'ownerA'])('%s no ve la lista', async (who) => {
      expect((await api().get(`${base()}/insurance/expiring`).set(as(who))).status).toBe(403);
    });

    test('la administración de otro barrio no la ve', async () => {
      expect((await api().get(`${base()}/insurance/expiring`).set(as('adminB'))).status).toBe(403);
    });

    test('cada barrio ve solo lo suyo', async () => {
      expect(await api().get(`${base(barrioB)}/insurance/expiring`).set(as('adminB')).expect(200)).toHaveProperty('body', []);
    });
  });

  describe('retirar un archivo cargado por error', () => {
    const withdraw = (who: string, id: string, body: Body = { reason: 'Era de otra persona' }) =>
      api().post(`${base()}/insurance-documents/${id}/withdraw`).set(as(who)).send(body);

    test('se retira con motivo: queda guardado y figura retirado', async () => {
      const personId = await newEmployee();
      const doc = (await upload('adminA', personPath(personId), docBody()).expect(201)).body as Doc;
      const res = await withdraw('adminA', doc.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        id: doc.id,
        state: 'withdrawn',
        withdrawal: { reason: 'Era de otra persona', byName: 'Usuario de Prueba', at: expect.any(String) },
      });
      const list = (await api().get(personPath(personId)).set(as('adminA')).expect(200)).body as Doc[];
      expect(list.map((d) => [d.id, d.state])).toEqual([[doc.id, 'withdrawn']]);
      expect(await sql(barrioA, 'select id from insurance_documents where id = $1', [doc.id])).toHaveLength(1);
      // Sigue guardado para la administración, que puede abrirlo para ver qué se había cargado.
      await api().get(`${base()}/insurance-documents/${doc.id}/file`).set(as('adminA')).expect(200);
    });

    test('un retirado no cuenta para el vencimiento de la persona ni para los avisos', async () => {
      const personId = await newEmployee();
      await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, 5) })).expect(201);
      const wrong = (await upload('adminA', personPath(personId), docBody({ validUntil: addDays(today, 3000) })).expect(201))
        .body as Doc;
      let person = await api().get(`${base()}/persons/${personId}`).set(as('adminA')).expect(200);
      expect(person.body.insuranceUntil).toBe(addDays(today, 3000));
      await withdraw('adminA', wrong.id).expect(201);
      person = await api().get(`${base()}/persons/${personId}`).set(as('adminA')).expect(200);
      expect(person.body.insuranceUntil).toBe(addDays(today, 5));
      const expiring = (await api().get(`${base()}/insurance/expiring`).set(as('adminA')).expect(200)).body as Doc[];
      expect(expiring.map((e) => e.id)).toContain(personId);
    });

    test('el del obrero vuelve al seguro que queda cargado; sin otro, queda vencido hasta cargar el bueno', async () => {
      const worker = await newWorker();
      await upload('adminA', workerPath(worker), docBody({ validUntil: addDays(today, 40) })).expect(201);
      const wrong = (await upload('adminA', workerPath(worker), docBody({ validUntil: addDays(today, 900) })).expect(201))
        .body as Doc;
      expect(await insuranceOf(worker.workerId)).toBe(addDays(today, 900));
      await withdraw('staffA', wrong.id).expect(201);
      expect(await insuranceOf(worker.workerId)).toBe(addDays(today, 40));

      const alone = await newWorker();
      const only = (await upload('adminA', workerPath(alone), docBody({ validUntil: addDays(today, 500) })).expect(201))
        .body as Doc;
      await withdraw('adminA', only.id).expect(201);
      expect(await insuranceOf(alone.workerId)).toBe(addDays(today, -1));
    });

    test('pide motivo, se retira una sola vez y solo quien lo carga', async () => {
      const worker = await newWorker();
      const doc = (await upload('adminA', workerPath(worker), docBody()).expect(201)).body as Doc;
      const noReason = await withdraw('adminA', doc.id, {});
      expect(noReason.status).toBe(400);
      expect(noReason.body.errors[0]).toMatchObject({ field: 'reason', message: 'Escribí por qué lo retirás.' });
      await withdraw('guardA', doc.id).expect(403);
      await withdraw('ownerA', doc.id).expect(403);
      await withdraw('adminA', doc.id).expect(201);
      const again = await withdraw('adminA', doc.id);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese archivo ya estaba retirado.');
      await api().post(`${base(barrioB)}/insurance-documents/${doc.id}/withdraw`).set(as('adminB')).send({ reason: 'x' }).expect(404);
    });

    test('la guardia no ve los retirados de una persona del padrón', async () => {
      const personId = await newEmployee();
      const doc = (await upload('adminA', personPath(personId), docBody()).expect(201)).body as Doc;
      await withdraw('adminA', doc.id).expect(201);
      const seen = (await api().get(personPath(personId)).set(as('guardA')).expect(200)).body as Doc[];
      expect(seen).toEqual([]);
      await api().get(`${base()}/insurance-documents/${doc.id}/file`).set(as('guardA')).expect(404);
    });

    test('queda en la auditoría con el motivo', async () => {
      const personId = await newEmployee();
      const doc = (await upload('adminA', personPath(personId), docBody()).expect(201)).body as Doc;
      await withdraw('adminA', doc.id, { reason: 'Póliza vieja' }).expect(201);
      const [audit] = await sql<{ entity_id: string; detail: Body }>(
        barrioA,
        "select entity_id, detail from audit_log where action = 'insurance.withdraw' and detail->>'documentId' = $1",
        [doc.id],
      );
      expect(audit).toMatchObject({ entity_id: personId, detail: { documentId: doc.id, personId, reason: 'Póliza vieja' } });
    });
  });
});
