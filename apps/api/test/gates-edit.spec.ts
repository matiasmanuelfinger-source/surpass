import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/**
 * Renombrar y dar de baja accesos y puestos de guardia. Un puesto no se borra, porque los turnos
 * y los movimientos apuntan a él: se da de baja, deja de ofrecerse a la guardia y se puede
 * reactivar.
 */
describe('renombrar y dar de baja accesos y puestos', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;

  const newGate = async (barrio = barrioA, who = 'adminA') =>
    (await api().post(`${base(barrio)}/gates`).set(as(who)).send({ name: unique('Acceso') }).expect(201)).body as { id: string; name: string };
  const newPost = async (gateId: string, barrio = barrioA, who = 'adminA') =>
    (await api().post(`${base(barrio)}/gates/${gateId}/posts`).set(as(who)).send({ name: unique('Puesto') }).expect(201)).body as {
      id: string;
      name: string;
    };
  const patchGate = (id: string, body: unknown, who = 'adminA', barrio = barrioA) =>
    api().patch(`${base(barrio)}/gates/${id}`).set(as(who)).send(body as object);
  const patchPost = (id: string, body: unknown, who = 'adminA', barrio = barrioA) =>
    api().patch(`${base(barrio)}/guard-posts/${id}`).set(as(who)).send(body as object);
  const gates = async () => (await api().get(`${base()}/gates`).set(as('adminA')).expect(200)).body as { id: string; name: string; active: boolean }[];
  const posts = async () =>
    (await api().get(`${base()}/guard-posts`).set(as('adminA')).expect(200)).body as { id: string; name: string; gateId: string; active: boolean }[];
  const offered = async (who = 'guardA') =>
    ((await api().get(`${base()}/guard/posts`).set(as(who)).expect(200)).body as { id: string }[]).map((p) => p.id);
  const openShift = (postId: string, who = 'guardA') => api().post(`${base()}/shifts`).set(as(who)).send({ guardPostId: postId });
  /** Cerrar el turno cierra también esa sesión: para seguir, el guardia vuelve a ingresar. */
  const closeShift = async (who = 'guardA') => {
    const res = await api().post(`${base()}/shifts/current/close`).set(as(who)).send({});
    if (res.status === 200) tokens[who] = await login(app, users[who]);
    return res;
  };
  const audit = async (action: string, entityId: string) =>
    db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ actor_user_id: string; entity: string; detail: Record<string, unknown> }>(
        'select actor_user_id, entity, detail from audit_log where action = $1 and entity_id = $2 order by id',
        [action, entityId],
      );
      return rows;
    });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardA2: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('accesos', () => {
    test('un acceso nuevo figura activo', async () => {
      const gate = await newGate();
      expect(await gates()).toContainEqual({ id: gate.id, name: gate.name, active: true });
    });

    test('cambia el nombre de un acceso', async () => {
      const gate = await newGate();
      const name = unique('Portería');
      const res = await patchGate(gate.id, { name: `  ${name} ` });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: gate.id, name, active: true });
      expect(await gates()).toContainEqual(res.body);
      expect(await audit('gate.update', gate.id)).toEqual([{ actor_user_id: users.adminA.id, entity: 'gate', detail: { name } }]);
    });

    test('un nombre que ya tiene otro acceso del barrio responde 409', async () => {
      const one = await newGate();
      const two = await newGate();
      const res = await patchGate(two.id, { name: one.name });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ya existe un acceso con ese nombre');
    });

    test('da de baja un acceso sin puestos activos y lo reactiva', async () => {
      const gate = await newGate();
      const post = await newPost(gate.id);
      await patchPost(post.id, { active: false }).expect(200);
      const off = await patchGate(gate.id, { active: false });
      expect(off.status).toBe(200);
      expect(off.body).toEqual({ id: gate.id, name: gate.name, active: false });
      expect(await gates()).toContainEqual(off.body);
      const on = await patchGate(gate.id, { active: true });
      expect(on.body.active).toBe(true);
      expect(await audit('gate.update', gate.id)).toEqual([
        { actor_user_id: users.adminA.id, entity: 'gate', detail: { active: false } },
        { actor_user_id: users.adminA.id, entity: 'gate', detail: { active: true } },
      ]);
    });

    test('no da de baja un acceso que todavía tiene puestos activos', async () => {
      const gate = await newGate();
      await newPost(gate.id);
      const res = await patchGate(gate.id, { active: false });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese acceso tiene puestos activos. Dalos de baja primero.');
      expect(await gates()).toContainEqual({ id: gate.id, name: gate.name, active: true });
    });

    test('no se le agregan puestos a un acceso dado de baja', async () => {
      const gate = await newGate();
      await patchGate(gate.id, { active: false }).expect(200);
      const res = await api().post(`${base()}/gates/${gate.id}/posts`).set(as('adminA')).send({ name: 'Puesto nuevo' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese acceso está dado de baja. Reactivalo para agregarle puestos.');
    });

    test.each([
      ['sin ningún dato', {}],
      ['con el nombre vacío', { name: '  ' }],
      ['con un campo que no existe', { name: 'Acceso', communityId: '2b1e0e0c-7c64-4e0c-9a3b-0d6b3f6f0a11' }],
      ['con activo que no es sí o no', { active: 'no' }],
    ])('rechaza el cambio %s', async (_what, body) => {
      const gate = await newGate();
      expect((await patchGate(gate.id, body)).status).toBe(400);
    });

    test('un acceso de otro barrio no existe, y solo configura quien puede configurar el barrio', async () => {
      const other = await newGate(barrioB, 'adminB');
      const res = await patchGate(other.id, { name: 'Intruso' });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El acceso no existe en este barrio');
      expect((await patchGate(other.id, { name: 'Intruso' }, 'adminA', barrioB)).status).toBe(403);
      const gate = await newGate();
      for (const who of ['staffA', 'guardA']) expect((await patchGate(gate.id, { name: 'Cambio' }, who)).status).toBe(403);
      expect(await gates()).toContainEqual({ id: gate.id, name: gate.name, active: true });
    });
  });

  describe('puestos de guardia', () => {
    test('cambia el nombre de un puesto', async () => {
      const gate = await newGate();
      const post = await newPost(gate.id);
      const name = unique('Garita');
      const res = await patchPost(post.id, { name });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: post.id, name, gateId: gate.id, active: true });
      expect(await posts()).toContainEqual(res.body);
      expect(await audit('guard_post.update', post.id)).toEqual([{ actor_user_id: users.adminA.id, entity: 'guard_post', detail: { name } }]);
    });

    test('un nombre repetido en el mismo acceso responde 409; en otro acceso vale', async () => {
      const gate = await newGate();
      const one = await newPost(gate.id);
      const two = await newPost(gate.id);
      const res = await patchPost(two.id, { name: one.name });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ya existe un puesto con ese nombre en ese acceso');
      const elsewhere = await newPost((await newGate()).id);
      expect((await patchPost(elsewhere.id, { name: one.name })).status).toBe(200);
    });

    test('un puesto dado de baja deja de ofrecerse a la guardia y no se puede tomar', async () => {
      const post = await newPost((await newGate()).id);
      expect(await offered()).toContain(post.id);
      const res = await patchPost(post.id, { active: false });
      expect(res.status).toBe(200);
      expect(res.body.active).toBe(false);
      expect(await offered()).not.toContain(post.id);
      const shift = await openShift(post.id);
      expect(shift.status).toBe(409);
      expect(shift.body.message).toBe('Ese puesto está dado de baja.');
      // La administración lo sigue viendo, marcado, para poder reactivarlo.
      expect(await posts()).toContainEqual({ ...res.body, active: false });
    });

    test('reactivado, vuelve a ofrecerse y se puede tomar', async () => {
      const post = await newPost((await newGate()).id);
      await patchPost(post.id, { active: false }).expect(200);
      await patchPost(post.id, { active: true }).expect(200);
      expect(await offered('guardA2')).toContain(post.id);
      expect((await openShift(post.id, 'guardA2')).status).toBe(201);
      expect((await closeShift('guardA2')).status).toBe(200);
    });

    test('no da de baja un puesto con un guardia de turno', async () => {
      const post = await newPost((await newGate()).id);
      await openShift(post.id).expect(201);
      const res = await patchPost(post.id, { active: false });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Hay un guardia de turno en ese puesto. Tiene que cerrar el turno antes de darlo de baja.');
      expect((await closeShift()).status).toBe(200);
      expect((await patchPost(post.id, { active: false })).status).toBe(200);
    });

    test('no reactiva un puesto cuyo acceso está dado de baja', async () => {
      const gate = await newGate();
      const post = await newPost(gate.id);
      await patchPost(post.id, { active: false }).expect(200);
      await patchGate(gate.id, { active: false }).expect(200);
      const res = await patchPost(post.id, { active: true });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El acceso de ese puesto está dado de baja. Reactivá primero el acceso.');
    });

    test('lo que se registró en un puesto dado de baja sigue en el libro con su nombre', async () => {
      const post = await newPost((await newGate()).id);
      await openShift(post.id).expect(201);
      await api().post(`${base()}/logbook/entries`).set(as('guardA')).send({ body: 'Novedad de un puesto que después se da de baja' }).expect(201);
      expect((await closeShift()).status).toBe(200);
      await patchPost(post.id, { active: false }).expect(200);
      const book = await api().get(`${base()}/logbook/entries?postId=${post.id}`).set(as('adminA')).expect(200);
      expect(book.body.entries).toHaveLength(1);
      expect(book.body.entries[0]).toMatchObject({ guardPostName: post.name });
    });

    test.each([
      ['sin ningún dato', {}],
      ['con el nombre vacío', { name: '' }],
      ['queriendo pasarlo a otro acceso', { gateId: '2b1e0e0c-7c64-4e0c-9a3b-0d6b3f6f0a11' }],
    ])('rechaza el cambio %s', async (_what, body) => {
      const post = await newPost((await newGate()).id);
      expect((await patchPost(post.id, body)).status).toBe(400);
    });

    test('un puesto de otro barrio no existe, y solo configura quien puede configurar el barrio', async () => {
      const other = await newPost((await newGate(barrioB, 'adminB')).id, barrioB, 'adminB');
      const res = await patchPost(other.id, { active: false });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El puesto no existe en este barrio');
      expect((await patchPost(other.id, { active: false }, 'adminA', barrioB)).status).toBe(403);
      const post = await newPost((await newGate()).id);
      for (const who of ['staffA', 'guardA']) expect((await patchPost(post.id, { active: false }, who)).status).toBe(403);
      expect(await offered()).toContain(post.id);
    });
  });
});
