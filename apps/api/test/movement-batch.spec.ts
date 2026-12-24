import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/**
 * Ingreso y salida de varios juntos, como el «ingreso múltiple» de OpenKey: un auto con varios, una
 * cuadrilla. Cada uno pasa por las mismas reglas que de a uno, en una sola transacción: si uno no
 * puede, no entra ni sale ninguno y la respuesta dice cuál.
 */
describe('ingreso y salida de varios juntos', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Row = Record<string, unknown> & { id: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(37_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async () =>
    (await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, unique('M')]))[0].id;
  const newPerson = async (fullName: string) =>
    (
      await sql(barrioA, 'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id', [
        barrioA,
        fullName,
        dni(),
      ])
    )[0].id;
  const link = (lotId: string, personId: string, kind: string) =>
    sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      lotId,
      personId,
      kind,
    ]);
  const movementsOf = (lotId: string) =>
    sql<{ full_name: string; direction: string; plate: string | null }>(
      barrioA,
      'select full_name, direction, plate from movements where lot_id = $1 order by occurred_at, full_name',
      [lotId],
    );
  const enterMany = (entries: unknown[], who = 'guardA', barrio = barrioA) =>
    api().post(`${base(barrio)}/movements/entries/batch`).set(as(who)).send({ entries });
  const exitMany = (exits: unknown[], who = 'guardA') =>
    api().post(`${base()}/movements/exits/batch`).set(as(who)).send({ exits });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardIdle: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso Varios');
    const [post] = await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioA,
      gate,
      'Puesto Varios',
    ]);
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('una familia entra junta en el auto: cada uno con su movimiento y la patente en el que maneja', async () => {
    const lotId = await newLot();
    const owner = await newPerson('Laura Auto');
    const son = await newPerson('Tomás Auto');
    await link(lotId, owner, 'owner');
    await link(lotId, son, 'cohabitant');
    const res = await enterMany([
      { personId: owner, lotId, plate: 'AB123CD', vehicle: 'Fiat Cronos gris' },
      { personId: son, lotId },
    ]).expect(201);
    expect(res.body).toHaveLength(2);
    expect(res.body.map((m: Row) => m.fullName)).toEqual(['Laura Auto', 'Tomás Auto']);
    expect(await movementsOf(lotId)).toEqual([
      { full_name: 'Laura Auto', direction: 'entry', plate: 'AB123CD' },
      { full_name: 'Tomás Auto', direction: 'entry', plate: null },
    ]);
  });

  test('los que llegan en el auto quedan atados al que maneja, y buscando la patente salen todos juntos', async () => {
    const lotId = await newLot();
    const driver = await newPerson('Rita Volante');
    const kid = await newPerson('Iván Asiento');
    const other = await newPerson('Otto Aparte');
    for (const id of [driver, kid, other]) await link(lotId, id, 'employee');
    const [first, second] = (
      await enterMany([
        { personId: driver, lotId, plate: 'AE777RV', vehicle: 'Peugeot 208 rojo' },
        { personId: kid, lotId },
      ]).expect(201)
    ).body as Row[];
    await api().post(`${base()}/movements/entries`).set(as('guardA')).send({ personId: other, lotId }).expect(201);
    // Adentro ahora dice con qué vehículo llegó el acompañante.
    const inside = (await api().get(`${base()}/movements/inside`).set(as('guardA')).expect(200)).body as Row[];
    expect(inside.find((e) => e.entryId === second.id)).toMatchObject({ plate: null, ridesWithPlate: 'AE777RV' });
    expect(inside.find((e) => e.entryId === first.id)).toMatchObject({ plate: 'AE777RV', ridesWithPlate: null });
    // Buscando la patente aparecen el que maneja y los que vinieron con él, no el que entró aparte.
    const found = (await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query: 'AE777RV' }).expect(200)).body;
    expect(found.inside.map((e: Row) => e.fullName)).toEqual(['Rita Volante', 'Iván Asiento']);
    expect(found.inside[1]).toMatchObject({ ridesWithPlate: 'AE777RV' });
    await exitMany(found.inside.map((e: Row) => ({ entryId: e.entryId }))).expect(201);
    expect((await movementsOf(lotId)).filter((m) => m.direction === 'exit').map((m) => m.full_name).sort()).toEqual([
      'Iván Asiento',
      'Rita Volante',
    ]);
  });

  test('sin patente en el primero, nadie queda atado a un vehículo', async () => {
    const lotId = await newLot();
    const a = await newPerson('Ana Pie');
    const b = await newPerson('Bea Pie');
    await link(lotId, a, 'employee');
    await link(lotId, b, 'employee');
    const res = await enterMany([{ personId: a, lotId }, { personId: b, lotId }]).expect(201);
    const rows = await sql<{ rides_with: string | null }>(barrioA, 'select rides_with from movements where id = any($1::uuid[])', [
      res.body.map((m: Row) => m.id),
    ]);
    expect(rows.map((r) => r.rides_with)).toEqual([null, null]);
  });

  test('una cuadrilla de empleados de la UF entra junta', async () => {
    const lotId = await newLot();
    const ids = [];
    for (const name of ['Pedro Cuadrilla', 'Juan Cuadrilla', 'Luis Cuadrilla']) {
      const id = await newPerson(name);
      await link(lotId, id, 'employee');
      ids.push(id);
    }
    const res = await enterMany(ids.map((personId) => ({ personId, lotId }))).expect(201);
    expect(res.body.map((m: Row) => m.category)).toEqual(['employee', 'employee', 'employee']);
  });

  test('si uno no puede entrar, no entra ninguno y la respuesta dice cuál', async () => {
    const lotId = await newLot();
    const employee = await newPerson('Ana Permitida');
    await link(lotId, employee, 'employee');
    const res = await enterMany([
      { personId: employee, lotId },
      { visitor: { fullName: 'Desconocido Sin Aviso', documentNumber: dni() }, lotId },
    ]);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'needs_approval', index: 1 });
    expect(res.body.message).toMatch(/Consultá a la UF/);
    expect(await movementsOf(lotId)).toEqual([]);
  });

  test('un bloqueado frena a todo el grupo', async () => {
    const lotId = await newLot();
    const ok = await newPerson('Bruno Bien');
    const blocked = await newPerson('Bruno Bloqueado');
    await link(lotId, ok, 'employee');
    await link(lotId, blocked, 'employee');
    await api()
      .post(`${base()}/blocks`)
      .set(as('adminA'))
      .send({ fullName: 'Bruno Bloqueado', personId: blocked, reason: 'Robó herramientas' })
      .expect(201);
    const res = await enterMany([
      { personId: ok, lotId },
      { personId: blocked, lotId },
    ]);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'blocked', index: 1 });
    expect(await movementsOf(lotId)).toEqual([]);
  });

  test('salen juntos, y si uno ya había salido no sale ninguno', async () => {
    const lotId = await newLot();
    const a = await newPerson('Carla Sale');
    const b = await newPerson('Diego Sale');
    await link(lotId, a, 'employee');
    await link(lotId, b, 'employee');
    const entered = await enterMany([
      { personId: a, lotId },
      { personId: b, lotId },
    ]).expect(201);
    const [first, second] = entered.body.map((m: Row) => m.id);
    await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ entryId: second }).expect(201);
    const twice = await exitMany([{ entryId: first }, { entryId: second }]);
    expect(twice.status).toBe(409);
    expect(twice.body.index).toBe(1);
    expect((await movementsOf(lotId)).filter((m) => m.direction === 'exit')).toHaveLength(1);

    const res = await exitMany([{ entryId: first }]).expect(201);
    expect(res.body[0]).toMatchObject({ direction: 'exit', fullName: 'Carla Sale' });
  });

  test('pide al menos uno y hasta 30', async () => {
    const empty = await enterMany([]);
    expect(empty.status).toBe(400);
    const lotId = await newLot();
    const many = await enterMany(Array.from({ length: 31 }, () => ({ visitor: { fullName: 'X' }, lotId })));
    expect(many.status).toBe(400);
    expect(many.body.errors[0].message).toBe('Se pueden registrar hasta 30 juntos');
  });

  test('pide turno abierto, y solo la guardia lo registra', async () => {
    const lotId = await newLot();
    const p = await newPerson('Eva Turno');
    await link(lotId, p, 'employee');
    const idle = await enterMany([{ personId: p, lotId }], 'guardIdle');
    expect(idle.status).toBe(409);
    expect(idle.body.index).toBe(0);
    await enterMany([{ personId: p, lotId }], 'adminA').expect(403);
    await enterMany([{ personId: p, lotId }], 'ownerA').expect(403);
  });

  test('cada ingreso del grupo queda en la auditoría', async () => {
    const lotId = await newLot();
    const a = await newPerson('Fede Audit');
    const b = await newPerson('Gabi Audit');
    await link(lotId, a, 'employee');
    await link(lotId, b, 'employee');
    const res = await enterMany([
      { personId: a, lotId },
      { personId: b, lotId },
    ]).expect(201);
    const audited = await sql<{ entity_id: string }>(
      barrioA,
      "select entity_id from audit_log where action = 'movement.entry' and entity_id = any($1::text[])",
      [res.body.map((m: Row) => m.id)],
    );
    expect(audited).toHaveLength(2);
  });
});
