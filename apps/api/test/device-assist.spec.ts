import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, ownerPool, unique } from './helpers';

/**
 * «Asistir» una lectura, como en OpenKey: cuando un equipo lee algo que no puede decidir solo (una
 * patente o una cara que no figura), la guardia completa el ingreso desde esa lectura. El
 * movimiento queda con el método del equipo y atado a la lectura, la barrera se abre y la lectura
 * figura atendida. Una lectura se asiste una sola vez, desde su puesto y en los 15 minutos.
 */
describe('asistir la lectura de un equipo', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let post1: string;
  let post2: string;
  let uf90: string;
  let ownerPerson: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = () => `/communities/${barrioA}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrioA, async (tx) => (await tx.query<R>(text, params)).rows);

  let seq = 0;
  const letters = () => {
    const n = seq++;
    return String.fromCharCode(65 + (n % 26)) + String.fromCharCode(65 + (Math.floor(n / 26) % 26));
  };
  const plate = () => `${letters()}${String(100 + (seq++ % 900))}${letters()}`;
  const dni = () => String(38_000_000 + (Date.now() % 100_000) * 10 + (seq++ % 1000)).slice(0, 8);

  const device = async (over: Body = {}) => {
    const res = await api()
      .post(`${base()}/devices`)
      .set(as('support'))
      .send({ guardPostId: post1, name: 'Equipo ' + unique('e'), brand: 'hikvision', kind: 'plate_camera', direction: 'entry', ...over })
      .expect(201);
    return res.body as { id: string; key: string };
  };
  /** Lectura que el equipo no puede decidir: queda para la guardia. */
  const pendingRead = async (key: string, value: string) => {
    const res = await api().post('/device-agent/reads').set('x-device-key', key).send({ value }).expect(201);
    expect(res.body.decision).toBe('guard');
    return res.body.readId as string;
  };
  const invite = (p: string) =>
    api()
      .post(`${base()}/lots/${uf90}/authorizations`)
      .set(as('ownerA'))
      .send({ kind: 'single', guestName: 'Visita ' + unique('v'), guestDocument: dni(), date: today })
      .expect(201)
      .then((r) => ({ ...r.body, plate: p }) as Body & { id: string; guestName: string; guestDocument: string });
  const enter = (body: Body, who = 'guardA') => api().post(`${base()}/movements/entries`).set(as(who)).send(body);
  const commands = (key: string) => api().get('/device-agent/commands').set('x-device-key', key).expect(200);

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guard2A: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    uf90 = (await sql('insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, '90']))[0].id;
    [{ id: ownerPerson }] = await sql(
      'insert into persons (community_id, full_name, document_number, user_id) values ($1, $2, $3, $4) returning id',
      [barrioA, 'Olga Noventa', dni(), users.ownerA.id],
    );
    await sql("insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')", [
      barrioA,
      uf90,
      ownerPerson,
    ]);
    const gate = await createGate(db, barrioA, 'Acceso Asistir');
    [post1, post2] = await Promise.all(
      ['Puesto A1', 'Puesto A2'].map(
        async (name) =>
          (await sql('insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [barrioA, gate, name]))[0]
            .id,
      ),
    );
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post1 }).expect(201);
    await api().post(`${base()}/shifts`).set(as('guard2A')).send({ guardPostId: post2 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la guardia completa el ingreso desde la lectura: método del equipo, patente leída y barrera abierta', async () => {
    const d = await device();
    const p = plate();
    const readId = await pendingRead(d.key, p);
    const invitation = await invite(p);
    const res = await enter({
      visitor: { fullName: invitation.guestName, documentNumber: invitation.guestDocument },
      lotId: uf90,
      authorizationId: invitation.id,
      deviceReadId: readId,
    }).expect(201);
    expect(res.body).toMatchObject({ method: 'plate', plate: p });
    const pending = await commands(d.key);
    expect(pending.body).toEqual([expect.objectContaining({ action: 'open' })]);
    const [assist] = await sql<{ movement_id: string }>('select movement_id from device_read_assists where read_id = $1', [readId]);
    expect(assist.movement_id).toBe(res.body.id);
  });

  test('la lectura figura atendida en el puesto, con quién entró', async () => {
    const d = await device();
    const p = plate();
    const readId = await pendingRead(d.key, p);
    const invitation = await invite(p);
    await enter({
      visitor: { fullName: invitation.guestName, documentNumber: invitation.guestDocument },
      lotId: uf90,
      authorizationId: invitation.id,
      deviceReadId: readId,
    }).expect(201);
    const reads = await api().get(`${base()}/guard/device-reads`).set(as('guardA')).expect(200);
    expect(reads.body.find((r: Body) => r.id === readId)).toMatchObject({
      assisted: { fullName: invitation.guestName, byName: expect.any(String) },
    });
  });

  test('una lectura se asiste una sola vez', async () => {
    const d = await device();
    const p = plate();
    const readId = await pendingRead(d.key, p);
    await enter({ personId: ownerPerson, lotId: uf90, deviceReadId: readId }).expect(201);
    const again = await enter({ visitor: { fullName: 'Otro', documentNumber: dni() }, lotId: uf90, deviceReadId: readId, approval: { answeredByPersonId: ownerPerson } });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('Esa lectura ya se atendió.');
  });

  test('solo se asiste desde el puesto del equipo', async () => {
    const d = await device();
    const readId = await pendingRead(d.key, plate());
    const res = await enter({ personId: ownerPerson, lotId: uf90, deviceReadId: readId }, 'guard2A');
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Esa lectura es de un equipo de otro puesto.');
  });

  test('una lectura que el equipo ya resolvió no se asiste', async () => {
    const d = await device();
    const [car] = await sql(
      'insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4) returning id',
      [barrioA, uf90, ownerPerson, plate()],
    );
    const [{ plate: p }] = await sql<{ plate: string }>('select plate from vehicles where id = $1', [car.id]);
    const opened = await api().post('/device-agent/reads').set('x-device-key', d.key).send({ value: p }).expect(201);
    expect(opened.body.decision).toBe('opened');
    const res = await enter({ personId: ownerPerson, lotId: uf90, deviceReadId: opened.body.readId });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Esa lectura no queda para la guardia.');
  });

  test('pasados 15 minutos la lectura ya no se asiste', async () => {
    const d = await device();
    const readId = await pendingRead(d.key, plate());
    // Se corre el reloj de la lectura, como dueño del esquema y con el barrio en contexto.
    const owner = ownerPool();
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.community_id', $1, true)", [barrioA]);
      await client.query('alter table device_reads disable trigger device_reads_no_change');
      await client.query("update device_reads set read_at = now() - interval '16 minutes' where id = $1", [readId]);
      await client.query('alter table device_reads enable trigger device_reads_no_change');
      await client.query('commit');
    } finally {
      client.release();
      await owner.end();
    }
    const res = await enter({ personId: ownerPerson, lotId: uf90, deviceReadId: readId });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Esa lectura es de hace más de 15 minutos: registrá el ingreso sin ella.');
  });

  test('una lectura de salida se asiste al registrar la salida', async () => {
    const entryDevice = await device();
    const exitDevice = await device({ direction: 'exit' });
    const invitation = await invite(plate());
    const entered = await enter({
      visitor: { fullName: invitation.guestName, documentNumber: invitation.guestDocument },
      lotId: uf90,
      authorizationId: invitation.id,
    }).expect(201);
    void entryDevice;
    // La cara de la visita no figura en el padrón: el facial de salida la deja para la guardia.
    const readId = await pendingRead(exitDevice.key, unique('X').slice(0, 20));
    const exit = await api()
      .post(`${base()}/movements/exits`)
      .set(as('guardA'))
      .send({ entryId: entered.body.id, deviceReadId: readId })
      .expect(201);
    expect(exit.body.method).toBe('plate');
    expect((await commands(exitDevice.key)).body).toHaveLength(1);
  });

  test('una lectura de entrada no sirve para una salida', async () => {
    const d = await device();
    const entered = await enter({ personId: ownerPerson, lotId: uf90 }).expect(201);
    void entered;
    const readId = await pendingRead(d.key, plate());
    const res = await api()
      .post(`${base()}/movements/exits`)
      .set(as('guardA'))
      .send({ personId: ownerPerson, lotId: uf90, plate: null, deviceReadId: readId });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Esa lectura es de un equipo de entrada.');
  });

  test('queda en la auditoría del ingreso', async () => {
    const d = await device();
    const readId = await pendingRead(d.key, plate());
    const res = await enter({ personId: ownerPerson, lotId: uf90, deviceReadId: readId }).expect(201);
    const [entry] = await sql<{ detail: Body }>(
      "select detail from audit_log where action = 'movement.entry' and entity_id = $1",
      [res.body.id],
    );
    expect(entry.detail).toMatchObject({ deviceReadId: readId });
  });

  test('la base no deja cambiar ni borrar una asistencia', async () => {
    const d = await device();
    const readId = await pendingRead(d.key, plate());
    await enter({ personId: ownerPerson, lotId: uf90, deviceReadId: readId }).expect(201);
    await expect(sql('delete from device_read_assists where read_id = $1', [readId])).rejects.toThrow();
  });
});
