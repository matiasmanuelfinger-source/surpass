import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createTestApp,
  createUser,
  login,
  unique,
} from './helpers';

/**
 * JPEG armado a mano con lo que la API mira: el comienzo, el bloque que dice el tamaño de la imagen
 * (SOF0) y el cierre. `tone` cambia un byte para tener dos fotos distintas del mismo tamaño.
 */
function jpeg(width: number, height: number, tone = 0x10): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, tone,
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03,
    0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ]);
}
const JPEG = jpeg(480, 640);
const OTHER_JPEG = jpeg(480, 640, 0x20);
const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;
/** Una foto que pasa el tope de los terminales faciales (200 KB). */
const heavy = () => {
  const bytes = Buffer.alloc(200_001, 0x20);
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0);
  bytes.set([0xff, 0xd9], bytes.length - 2);
  return bytes;
};

/**
 * Fotos del padrón para los faciales. La administración carga la foto de cada persona; el agente
 * del barrio baja la lista de quienes tienen que estar en cada terminal facial, con su foto, y
 * avisa qué cargó, qué quitó y qué falló. El panel muestra en qué faciales está cada persona.
 */
describe('fotos para los faciales', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let post: string;
  let postB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; entity_id: string }>(
      barrioA,
      'select detail, entity_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  let seq = 0;
  const dni = () => String(41_000_000 + (Date.now() % 100_000) * 10 + (seq++ % 1000)).slice(0, 8);
  type Body = Record<string, unknown>;

  const person = async (fullName: string, lotId: string, kind: string, over: Body = {}) => {
    const [p] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrioA, fullName, 'documentNumber' in over ? over.documentNumber : dni()],
    );
    await sql(
      barrioA,
      'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)',
      [barrioA, lotId, p.id, kind, over.validUntil ?? null],
    );
    return p.id;
  };
  const upload = (personId: string, bytes: Buffer | string, who = 'adminA', barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/persons/${personId}/photo`)
      .set(as(who))
      .send({ photo: typeof bytes === 'string' ? bytes : photoOf(bytes), consent: true });
  const device = async (over: Body = {}) => {
    const res = await api()
      .post(`${base()}/devices`)
      .set(as('support'))
      .send({
        guardPostId: post,
        name: 'Facial ' + unique('f'),
        brand: 'hikvision',
        kind: 'face_terminal',
        direction: 'entry',
        ...over,
      });
    expect(res.status).toBe(201);
    return res.body as { id: string; key: string };
  };
  const faces = (key: string) => api().get('/device-agent/faces').set('x-device-key', key);
  const facesOk = async (key: string) =>
    (await faces(key).expect(200)).body as {
      personId: string;
      documentNumber: string;
      fullName: string;
      photoId: string;
    }[];
  const report = (key: string, results: Body[]) =>
    api().post('/device-agent/faces/report').set('x-device-key', key).send({ results });
  const status = (deviceId: string, who = 'support') =>
    api().get(`${base()}/devices/${deviceId}/faces`).set(as(who));

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio con Faciales' });
    barrioB = await createCommunity(db);
    [{ id: uf10 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '10',
    ]);
    [{ id: uf11 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '11',
    ]);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [{ id: post }] = await sql(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Puesto facial'],
    );
    const gateB = await createGate(db, barrioB, 'Acceso B');
    [{ id: postB }] = await sql(
      barrioB,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioB, gateB, 'Puesto B'],
    );
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('la foto en el padrón', () => {
    test('la administración carga la foto de una persona; se audita y se sirve solo por la API', async () => {
      const id = await person('Rita Diez', uf10, 'owner');
      const res = await upload(id, JPEG);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: expect.any(String), uploadedBy: expect.any(String) });
      const detail = await api().get(`${base()}/persons/${id}`).set(as('adminA')).expect(200);
      expect(detail.body.photo).toMatchObject({ id: res.body.id });
      const file = await api().get(`${base()}/persons/${id}/photo`).set(as('adminA')).expect(200);
      expect(file.headers['content-type']).toBe('image/jpeg');
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(file.body, JPEG)).toBe(0);
      expect((await auditOf('person.photo_upload')).at(-1)).toMatchObject({ entity_id: id });
    });

    test('cambiar la foto reemplaza la anterior: la vieja no queda guardada', async () => {
      const id = await person('Rita Cambia', uf10, 'owner');
      const first = (await upload(id, JPEG).expect(201)).body as { id: string };
      const second = (await upload(id, OTHER_JPEG).expect(201)).body as { id: string };
      expect(second.id).not.toBe(first.id);
      const stored = await sql(barrioA, 'select id from person_photos where person_id = $1', [id]);
      expect(stored.map((r) => r.id)).toEqual([second.id]);
      const file = await api().get(`${base()}/persons/${id}/photo`).set(as('adminA')).expect(200);
      expect(Buffer.compare(file.body, OTHER_JPEG)).toBe(0);
    });

    test('quitar la foto la borra de verdad y se audita', async () => {
      const id = await person('Rita Quita', uf10, 'owner');
      await upload(id, JPEG).expect(201);
      await api().delete(`${base()}/persons/${id}/photo`).set(as('adminA')).expect(200);
      expect(await sql(barrioA, 'select id from person_photos where person_id = $1', [id])).toHaveLength(0);
      await api().get(`${base()}/persons/${id}/photo`).set(as('adminA')).expect(404);
      const detail = await api().get(`${base()}/persons/${id}`).set(as('adminA')).expect(200);
      expect(detail.body.photo).toBeNull();
      expect((await auditOf('person.photo_remove')).at(-1)).toMatchObject({ entity_id: id });
      await api().delete(`${base()}/persons/${id}/photo`).set(as('adminA')).expect(404);
    });

    test.each([
      ['una imagen que no es JPEG', photoOf(Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml')],
      ['un texto disfrazado de JPEG', photoOf(Buffer.from('hola'))],
      ['una foto de más de 200 KB', photoOf(heavy())],
      ['una foto muy chica para que el facial reconozca la cara', photoOf(jpeg(240, 320))],
      ['un JPEG que no dice su tamaño', photoOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]))],
    ])('rechaza %s', async (_name, photo) => {
      const id = await person('Rita Rechazo', uf10, 'owner');
      const res = await upload(id, photo);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/JPEG|pesada|chica/);
    });

    test('la carga la administración; la guardia y el vecino no, y nadie de otro barrio', async () => {
      const id = await person('Rita Permisos', uf10, 'owner');
      await upload(id, JPEG, 'guardA').expect(403);
      await upload(id, JPEG, 'ownerA').expect(403);
      await upload(id, JPEG, 'chiefA').expect(403);
      await upload(id, JPEG, 'adminB', barrioA).expect(403);
      // Desde otro barrio la persona no existe.
      const other = await api()
        .post(`${base(barrioB)}/persons/${id}/photo`)
        .set(as('adminB'))
        .send({ photo: photoOf(JPEG), consent: true });
      expect(other.status).toBe(404);
      await upload(id, JPEG).expect(201);
      // La guardia la ve, para reconocer a quien llega.
      await api().get(`${base()}/persons/${id}/photo`).set(as('guardA')).expect(200);
      await api().get(`${base()}/persons/${id}/photo`).set(as('ownerA')).expect(403);
      await api().delete(`${base()}/persons/${id}/photo`).set(as('guardA')).expect(403);
    });
  });

  describe('la lista de cada facial', () => {
    test('el agente baja a quienes tienen foto, documento y un vínculo vigente con una UF activa', async () => {
      const face = await device();
      const conFoto = await person('Ana Con Foto', uf10, 'owner');
      await upload(conFoto, JPEG).expect(201);
      const empleado = await person('Beto Empleado', uf10, 'employee');
      await upload(empleado, JPEG).expect(201);
      const sinFoto = await person('Ceci Sin Foto', uf10, 'owner');
      const sinDoc = await person('Dani Sin Documento', uf10, 'owner', { documentNumber: null });
      await upload(sinDoc, JPEG).expect(201);
      const vencido = await person('Eli Vencido', uf10, 'tenant', { validUntil: '2020-01-01' });
      await upload(vencido, JPEG).expect(201);

      const list = await facesOk(face.key);
      const ids = list.map((f) => f.personId);
      expect(ids).toEqual(expect.arrayContaining([conFoto, empleado]));
      expect(ids).not.toContain(sinFoto);
      expect(ids).not.toContain(sinDoc);
      expect(ids).not.toContain(vencido);
      const ana = list.find((f) => f.personId === conFoto)!;
      expect(ana).toMatchObject({ fullName: 'Ana Con Foto', documentNumber: expect.any(String), photoId: expect.any(String) });
      // Cada persona una sola vez, aunque tenga más de una UF.
      await sql(
        barrioA,
        'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)',
        [barrioA, uf11, conFoto, 'owner'],
      );
      expect((await facesOk(face.key)).filter((f) => f.personId === conFoto)).toHaveLength(1);
    });

    test('quien tiene un bloqueo vigente no va a los faciales', async () => {
      const face = await device();
      const id = await person('Gabi Bloqueada', uf10, 'owner');
      await upload(id, JPEG).expect(201);
      expect((await facesOk(face.key)).map((f) => f.personId)).toContain(id);
      await api()
        .post(`${base()}/blocks`)
        .set(as('adminA'))
        .send({ personId: id, fullName: 'Gabi Bloqueada', reason: 'Pidió la administración' })
        .expect(201);
      expect((await facesOk(face.key)).map((f) => f.personId)).not.toContain(id);
    });

    test('la UF dada de baja deja de mandar a su gente', async () => {
      const [{ id: ufBaja }] = await sql(
        barrioA,
        'insert into lots (community_id, code) values ($1, $2) returning id',
        [barrioA, unique('B').slice(0, 10)],
      );
      const face = await device();
      const id = await person('Hugo De Baja', ufBaja, 'owner');
      await upload(id, JPEG).expect(201);
      expect((await facesOk(face.key)).map((f) => f.personId)).toContain(id);
      await sql(barrioA, "update lots set retired_at = now(), retired_reason = 'Se unió a otra' where id = $1", [ufBaja]);
      expect((await facesOk(face.key)).map((f) => f.personId)).not.toContain(id);
    });

    test('el agente baja la foto de cada persona de la lista, y nada más', async () => {
      const face = await device();
      const id = await person('Iris Foto', uf10, 'owner');
      const { id: photoId } = (await upload(id, JPEG).expect(201)).body as { id: string };
      const res = await api().get(`/device-agent/faces/${photoId}`).set('x-device-key', face.key).expect(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(Buffer.compare(res.body, JPEG)).toBe(0);
      // Una foto de alguien que no va a los faciales no se entrega.
      const fuera = await person('Iris Vencida', uf10, 'tenant', { validUntil: '2020-01-01' });
      const { id: outside } = (await upload(fuera, JPEG).expect(201)).body as { id: string };
      await api().get(`/device-agent/faces/${outside}`).set('x-device-key', face.key).expect(404);
      await api().get(`/device-agent/faces/${photoId}`).expect(401);
    });

    test('solo un terminal facial pide la lista: una cámara de patentes no', async () => {
      const camera = await device({ kind: 'plate_camera' });
      const res = await faces(camera.key);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/facial/);
      await faces('sp.otra.cosa').expect(401);
    });

    test('un facial de otro barrio no ve a la gente de este', async () => {
      const id = await person('Juan Solo A', uf10, 'owner');
      await upload(id, JPEG).expect(201);
      const res = await api()
        .post(`${base(barrioB)}/devices`)
        .set(as('support'))
        .send({ guardPostId: postB, name: 'Facial B', brand: 'zkteco', kind: 'face_terminal', direction: 'entry' })
        .expect(201);
      const list = await facesOk(res.body.key);
      expect(list.map((f) => f.personId)).not.toContain(id);
    });
  });

  describe('lo que avisa el agente', () => {
    test('el estado de cada persona en cada facial sale de lo último que avisó el agente', async () => {
      const face = await device();
      const ana = await person('Ana Estado', uf10, 'owner');
      const beto = await person('Beto Estado', uf10, 'owner');
      const ceci = await person('Ceci Estado', uf10, 'owner');
      const fotoAna = (await upload(ana, JPEG).expect(201)).body.id as string;
      const fotoBeto = (await upload(beto, JPEG).expect(201)).body.id as string;
      await upload(ceci, JPEG).expect(201);

      let res = await status(face.id).expect(200);
      const stateOf = (body: { people: { personId: string; state: string }[] }, id: string) =>
        body.people.find((p) => p.personId === id)?.state;
      expect(stateOf(res.body, ana)).toBe('pending');

      const sent = await report(face.key, [
        { personId: ana, photoId: fotoAna, result: 'loaded' },
        { personId: beto, photoId: fotoBeto, result: 'failed', message: 'Cara no detectada' },
      ]);
      expect(sent.status).toBe(201);
      expect(sent.body).toEqual({ saved: 2 });

      res = await status(face.id).expect(200);
      expect(stateOf(res.body, ana)).toBe('loaded');
      expect(stateOf(res.body, beto)).toBe('failed');
      expect(stateOf(res.body, ceci)).toBe('pending');
      expect(res.body.people.find((p: Body) => p.personId === beto)).toMatchObject({ message: 'Cara no detectada' });
      expect(res.body.summary).toMatchObject({ loaded: expect.any(Number), failed: expect.any(Number) });

      // Una foto nueva vuelve a quedar pendiente hasta que el agente la cargue.
      await upload(ana, OTHER_JPEG).expect(201);
      res = await status(face.id).expect(200);
      expect(stateOf(res.body, ana)).toBe('pending');
    });

    test('quien sale de la lista queda por quitar hasta que el agente avisa que lo quitó', async () => {
      const face = await device();
      const id = await person('Dora Se Va', uf10, 'tenant');
      const photoId = (await upload(id, JPEG).expect(201)).body.id as string;
      await report(face.key, [{ personId: id, photoId, result: 'loaded' }]).expect(201);
      await sql(barrioA, "update lot_links set valid_until = '2020-01-01' where person_id = $1", [id]);
      let res = await status(face.id).expect(200);
      expect(res.body.people.find((p: Body) => p.personId === id)).toMatchObject({ state: 'remove' });
      await report(face.key, [{ personId: id, photoId: null, result: 'removed' }]).expect(201);
      res = await status(face.id).expect(200);
      expect(res.body.people.find((p: Body) => p.personId === id)).toBeUndefined();
    });

    test('quitar la foto deja a la persona por quitar en los faciales donde estaba', async () => {
      const face = await device();
      const id = await person('Eva Sin Foto', uf10, 'owner');
      const photoId = (await upload(id, JPEG).expect(201)).body.id as string;
      await report(face.key, [{ personId: id, photoId, result: 'loaded' }]).expect(201);
      await api().delete(`${base()}/persons/${id}/photo`).set(as('adminA')).expect(200);
      const res = await status(face.id).expect(200);
      expect(res.body.people.find((p: Body) => p.personId === id)).toMatchObject({ state: 'remove' });
    });

    test('lo avisado no se edita ni se borra', async () => {
      const face = await device();
      const id = await person('Fede Historia', uf10, 'owner');
      const photoId = (await upload(id, JPEG).expect(201)).body.id as string;
      await report(face.key, [{ personId: id, photoId, result: 'loaded' }]).expect(201);
      await expect(sql(barrioA, "update face_syncs set result = 'failed' where person_id = $1", [id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from face_syncs where person_id = $1', [id])).rejects.toThrow();
    });

    test('el aviso se valida: personas de este barrio y resultados conocidos', async () => {
      const face = await device();
      const id = await person('Gino Valida', uf10, 'owner');
      await report(face.key, [{ personId: id, photoId: null, result: 'hecho' }]).expect(400);
      await report(face.key, []).expect(400);
      const ajena = await api()
        .post(`${base(barrioB)}/devices`)
        .set(as('support'))
        .send({ guardPostId: postB, name: 'Otro facial', brand: 'dahua', kind: 'face_terminal', direction: 'exit' })
        .expect(201);
      // Desde otro barrio esa persona no existe: no se anota nada.
      const res = await report(ajena.body.key, [{ personId: id, photoId: null, result: 'loaded' }]);
      expect(res.status).toBe(400);
      const camera = await device({ kind: 'tag_reader' });
      await report(camera.key, [{ personId: id, photoId: null, result: 'removed' }]).expect(409);
    });
  });

  describe('lo que ve el panel', () => {
    test('soporte, la administración y el jefe de seguridad ven el estado; la guardia no', async () => {
      const face = await device();
      await status(face.id, 'support').expect(200);
      await status(face.id, 'adminA').expect(200);
      await status(face.id, 'chiefA').expect(200);
      await status(face.id, 'guardA').expect(403);
      const list = await api().get(`${base()}/devices`).set(as('adminA')).expect(200);
      const listed = list.body.find((d: Body) => d.id === face.id);
      expect(listed.faces).toMatchObject({
        expected: expect.any(Number),
        loaded: 0,
        failed: 0,
        pending: expect.any(Number),
        remove: 0,
      });
      const camera = await device({ kind: 'plate_camera' });
      expect(list.body.find((d: Body) => d.id === camera.id)).toBeUndefined();
      const again = await api().get(`${base()}/devices`).set(as('adminA')).expect(200);
      expect(again.body.find((d: Body) => d.id === camera.id).faces).toBeNull();
    });

    test('la ficha de la persona dice en cuántos faciales está cargada', async () => {
      const face1 = await device();
      const face2 = await device({ brand: 'zkteco' });
      const id = await person('Hilda Dos Faciales', uf10, 'owner');
      const photoId = (await upload(id, JPEG).expect(201)).body.id as string;
      await report(face1.key, [{ personId: id, photoId, result: 'loaded' }]).expect(201);
      const detail = await api().get(`${base()}/persons/${id}`).set(as('adminA')).expect(200);
      expect(detail.body.faceTerminals).toMatchObject({ loaded: 1, total: expect.any(Number) });
      expect(detail.body.faceTerminals.total).toBeGreaterThanOrEqual(2);
      await report(face2.key, [{ personId: id, photoId, result: 'loaded' }]).expect(201);
      const after = await api().get(`${base()}/persons/${id}`).set(as('adminA')).expect(200);
      expect(after.body.faceTerminals.loaded).toBe(2);
    });

    test('soporte simula la carga de un facial: todo lo pendiente queda cargado y lo que sobra, quitado', async () => {
      const face = await device();
      const id = await person('Iván Simulado', uf10, 'owner');
      await upload(id, JPEG).expect(201);
      const sim = await api().post(`${base()}/devices/${face.id}/faces/simulate`).set(as('support'));
      expect(sim.status).toBe(201);
      const res = await status(face.id).expect(200);
      expect(res.body.people.find((p: Body) => p.personId === id)).toMatchObject({ state: 'loaded', simulated: true });
      expect(res.body.summary.pending).toBe(0);
      expect(res.body.summary.remove).toBe(0);
      await api().post(`${base()}/devices/${face.id}/faces/simulate`).set(as('adminA')).expect(403);
      expect((await auditOf('device.faces_simulate')).at(-1)?.detail).toMatchObject({ facesLoaded: expect.any(Number) });
    });
  });

  describe('la foto propia desde el portal', () => {
    let vecino: TestUser;
    let vecinoId: string;
    const mine = (who = 'vecino') => api().get(`${base()}/faces/mine`).set(as(who));
    const uploadMine = (bytes: Buffer, who = 'vecino') =>
      api().post(`${base()}/faces/mine`).set(as(who)).send({ photo: photoOf(bytes), consent: true });

    beforeAll(async () => {
      vecino = await createUser(db, { role: 'owner', communityId: barrioA });
      tokens.vecino = await login(app, vecino);
      vecinoId = await person('Vicente Portal', uf10, 'owner');
      await sql(barrioA, 'update persons set user_id = $2 where id = $1', [vecinoId, vecino.id]);
      const sinFicha = await createUser(db, { role: 'tenant', communityId: barrioA });
      tokens.sinFicha = await login(app, sinFicha);
    });

    test('el vecino ve que no tiene foto y la carga él mismo la primera vez; se audita', async () => {
      let res = await mine().expect(200);
      expect(res.body).toMatchObject({ personId: vecinoId, photo: null, canUpload: true, message: null });
      const up = await uploadMine(JPEG);
      expect(up.status).toBe(201);
      res = await mine().expect(200);
      expect(res.body).toMatchObject({ photo: { id: up.body.id }, canUpload: false, faceTerminals: expect.any(Object) });
      const file = await api().get(`${base()}/faces/mine/photo`).set(as('vecino')).expect(200);
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(file.body, JPEG)).toBe(0);
      expect((await auditOf('person.photo_upload')).at(-1)).toMatchObject({
        entity_id: vecinoId,
        detail: expect.objectContaining({ own: true }),
      });
    });

    test('para cambiarla después se la pide a la administración: no la reemplaza solo', async () => {
      const res = await uploadMine(OTHER_JPEG);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/administración/);
      // Si la administración la quita, la vuelve a cargar él.
      await api().delete(`${base()}/persons/${vecinoId}/photo`).set(as('adminA')).expect(200);
      await uploadMine(OTHER_JPEG).expect(201);
    });

    test('la misma revisión que en el padrón: muy chica o que no es JPEG, no', async () => {
      await api().delete(`${base()}/persons/${vecinoId}/photo`).set(as('adminA')).expect(200);
      expect((await uploadMine(jpeg(200, 260))).status).toBe(400);
      expect((await uploadMine(Buffer.from('hola'))).status).toBe(400);
      expect((await mine()).body.photo).toBeNull();
    });

    test('solo un vecino con ficha en el padrón y una UF vigente; la guardia y la administración no usan esta ruta', async () => {
      const res = await mine('sinFicha').expect(200);
      expect(res.body).toMatchObject({ personId: null, canUpload: false, message: expect.stringMatching(/padrón/) });
      const up = await uploadMine(JPEG, 'sinFicha');
      expect(up.status).toBe(404);
      expect(up.body.message).toMatch(/padrón/);
      await mine('guardA').expect(403);
      await mine('adminA').expect(403);
      await sql(barrioA, "update lot_links set valid_until = '2020-01-01' where person_id = $1", [vecinoId]);
      expect((await mine()).body.personId).toBeNull();
      await sql(barrioA, 'update lot_links set valid_until = null where person_id = $1', [vecinoId]);
    });

    // Ley 25.326: la foto para el facial es un dato biométrico y pide consentimiento expreso.
    const consentsOf = (personId: string) =>
      sql<{ own: boolean; given_by: string; given_by_name: string; policy_version: string }>(
        barrioA,
        'select own, given_by, given_by_name, policy_version from face_consents where person_id = $1 order by given_at',
        [personId],
      );

    test('sin aceptar el consentimiento no se guarda la foto, ni del portal ni del padrón', async () => {
      await sql(barrioA, 'delete from person_photos where person_id = $1', [vecinoId]);
      for (const consent of [undefined, false]) {
        const own = await api().post(`${base()}/faces/mine`).set(as('vecino')).send({ photo: photoOf(JPEG), consent });
        expect(own.status).toBe(400);
        expect(own.body.message).toMatch(/consentimiento/);
        const staff = await api()
          .post(`${base()}/persons/${vecinoId}/photo`)
          .set(as('adminA'))
          .send({ photo: photoOf(JPEG), consent });
        expect(staff.status).toBe(400);
        expect(staff.body.message).toMatch(/consentimiento/);
      }
      expect((await mine()).body.photo).toBeNull();
    });

    test('cada foto guardada deja asentado quién dio el consentimiento, con la versión de la política', async () => {
      const before = (await consentsOf(vecinoId)).length;
      await uploadMine(JPEG).expect(201);
      await api().delete(`${base()}/persons/${vecinoId}/photo`).set(as('adminA')).expect(200);
      await upload(vecinoId, OTHER_JPEG).expect(201);
      const after = await consentsOf(vecinoId);
      expect(after).toHaveLength(before + 2);
      expect(after.at(-2)).toMatchObject({ own: true, given_by: vecino.id, given_by_name: expect.any(String), policy_version: expect.any(String) });
      expect(after.at(-1)).toMatchObject({ own: false, policy_version: expect.any(String) });
      // El consentimiento queda aunque la foto se borre, y no se cambia ni se borra.
      await expect(sql(barrioA, 'delete from face_consents where person_id = $1', [vecinoId])).rejects.toThrow();
    });

    test('el vecino borra su foto cuando quiere y se audita; después puede volver a cargarla', async () => {
      await sql(barrioA, 'delete from person_photos where person_id = $1', [vecinoId]);
      await api().delete(`${base()}/faces/mine`).set(as('vecino')).expect(404);
      await uploadMine(JPEG).expect(201);
      const res = await api().delete(`${base()}/faces/mine`).set(as('vecino'));
      expect(res.status).toBe(200);
      expect((await mine()).body).toMatchObject({ photo: null, canUpload: true });
      expect((await auditOf('person.photo_remove')).at(-1)).toMatchObject({
        entity_id: vecinoId,
        detail: expect.objectContaining({ own: true }),
      });
      await api().delete(`${base()}/faces/mine`).set(as('guardA')).expect(403);
    });
  });
});
