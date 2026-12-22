import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Pedidos y reclamos: un residente vigente le escribe a la administración por su UF (una pérdida
 * de agua, un ruido, una duda de expensas). La administración, su personal o la intendencia lo
 * toman, contestan y lo dan por resuelto o rechazado. Nada se edita: el pedido es una
 * conversación de solo agregado y su estado sale del último cambio de estado.
 */
/** JPEG mínimo: alcanza con el encabezado y el cierre para que la API lo tome como foto. */
const jpeg = (mark: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, mark, 0xff, 0xd9]);
const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

describe('pedidos y reclamos', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let ufAlquilada: string;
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

  type Body = Record<string, unknown>;
  type View = Body & { id: string; status: string; updates: (Body & { id: string })[] };
  const LEAK = {
    category: 'maintenance',
    title: 'Pérdida de agua en la vereda',
    description: 'Sale agua de la tapa del medidor',
  };
  const create = (who: string, body: Body, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/requests`)
      .set(as(who))
      .send(body);
  const created = async (who = 'ownerA', lotId = uf10, body: Body = {}) => {
    const res = await create(who, { lotId, ...LEAK, ...body });
    expect(res.status).toBe(201);
    return res.body as View;
  };
  const update = (who: string, id: string, body: Body) =>
    api().post(`${base()}/requests/${id}/updates`).set(as(who)).send(body);
  const detail = (who: string, id: string) => api().get(`${base()}/requests/${id}`).set(as(who));
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const resident = async (
    userId: string,
    fullName: string,
    lotId: string,
    kind: string,
    dates: [number, number] | null = null,
  ) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrioA, fullName, userId],
    );
    await sql(
      barrioA,
      `insert into lot_links (community_id, lot_id, person_id, kind, valid_from, valid_until)
       values ($1, $2, $3, $4, current_date + $5::int, current_date + $6::int)`,
      [barrioA, lotId, person.id, kind, dates?.[0] ?? null, dates?.[1] ?? null],
    );
  };
  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Reclamos' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      maintenanceA: await createUser(db, { role: 'maintenance', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      cohabA: await createUser(db, { role: 'cohabitant', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      landlord: await createUser(db, { role: 'owner', communityId: barrioA }),
      tenant: await createUser(db, { role: 'tenant', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.ownerA.id, 'Olga Titular', uf10, 'owner');
    await resident(users.cohabA.id, 'Coni Conviviente', uf10, 'cohabitant');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
    await resident(users.landlord.id, 'Lola Locadora', ufAlquilada, 'owner');
    await resident(users.tenant.id, 'Tito Inquilino', ufAlquilada, 'tenant', [-30, 300]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el vecino escribe', () => {
    test('un residente abre un pedido por su UF y queda auditado', async () => {
      const res = await create('cohabA', { lotId: uf10, ...LEAK, title: '  Pérdida de agua en la vereda ' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        lotId: uf10,
        lotCode: '10',
        category: 'maintenance',
        title: 'Pérdida de agua en la vereda',
        description: 'Sale agua de la tapa del medidor',
        createdByName: 'Coni Conviviente',
        status: 'open',
        updates: [],
      });
      const audit = (await auditOf('request.create')).find((a) => a.detail.requestId === res.body.id);
      expect(audit).toMatchObject({ actor_user_id: users.cohabA.id, detail: { lotId: uf10, category: 'maintenance' } });
    });

    test.each([
      [{ title: ' ' }, 'Escribí de qué se trata.'],
      [{ description: '' }, 'Contá qué pasa.'],
      [{ category: 'expensas' }, null],
      [{ extra: 1 }, null],
    ])('rechaza datos inválidos: %j', async (change, message) => {
      const res = await create('ownerA', { lotId: uf10, ...LEAK, ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('solo escribe un residente vigente de esa UF', async () => {
      const res = await create('owner11', { lotId: uf10, ...LEAK });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo escribe un residente vigente de esa UF.');
      await create('landlord', { lotId: ufAlquilada, ...LEAK }).expect(403);
      await create('tenant', { lotId: ufAlquilada, ...LEAK }).expect(201);
    });

    test.each(['adminA', 'guardA', 'maintenanceA'])('%s no abre pedidos como vecino', async (who) => {
      await create(who, { lotId: uf10, ...LEAK }).expect(403);
    });

    test('el vecino ve los pedidos de sus UF, el más nuevo primero, y no los de otras', async () => {
      const older = await created('ownerA', uf10, { title: 'Luz de la calle quemada' });
      const newer = await created('cohabA', uf10, { title: 'Ruidos de obra un domingo', category: 'neighbors' });
      const other = await created('owner11', uf11);
      const list = (await api().get(`${base()}/requests/mine`).set(as('ownerA')).expect(200)).body as View[];
      const ids = list.map((r) => r.id);
      expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
      expect(ids).not.toContain(other.id);
      expect(list.every((r) => r.lotCode === '10')).toBe(true);
    });
  });

  describe('la administración contesta', () => {
    test('la administración, su personal y la intendencia ven todos los pedidos', async () => {
      const mine = await created('owner11', uf11);
      for (const who of ['adminA', 'staffA', 'maintenanceA']) {
        const list = (await api().get(`${base()}/requests`).set(as(who)).expect(200)).body as View[];
        expect(list.find((r) => r.id === mine.id)).toMatchObject({ lotCode: '11', createdByName: 'Omar Once' });
      }
      await api().get(`${base()}/requests`).set(as('ownerA')).expect(403);
      await api().get(`${base()}/requests`).set(as('guardA')).expect(403);
    });

    test('lo toma, contesta y lo da por resuelto; el estado sale del último cambio', async () => {
      const req = await created();
      const taken = await update('maintenanceA', req.id, { message: 'Mañana pasa el plomero', status: 'in_progress' });
      expect(taken.status).toBe(201);
      expect(taken.body).toMatchObject({ status: 'in_progress' });
      await update('ownerA', req.id, { message: 'Gracias, estoy a la tarde' }).expect(201);
      const done = await update('staffA', req.id, { message: 'Se cambió la junta', status: 'resolved' });
      expect(done.body.status).toBe('resolved');
      expect(done.body.updates.map((u: Body) => [u.authorName, u.fromStaff, u.status, u.message])).toEqual([
        ['Usuario de Prueba', true, 'in_progress', 'Mañana pasa el plomero'],
        ['Olga Titular', false, null, 'Gracias, estoy a la tarde'],
        ['Usuario de Prueba', true, 'resolved', 'Se cambió la junta'],
      ]);
      const audits = (await auditOf('request.update')).filter((a) => a.detail.requestId === req.id);
      expect(audits.map((a) => a.detail.status ?? null)).toEqual(['in_progress', null, 'resolved']);
    });

    test('la lista de la administración trae los abiertos primero y se filtra por estado', async () => {
      const open = await created();
      const closed = await created();
      await update('adminA', closed.id, { message: 'Listo', status: 'resolved' }).expect(201);
      const pending = (await api().get(`${base()}/requests?status=pending`).set(as('adminA')).expect(200))
        .body as View[];
      expect(pending.map((r) => r.id)).toContain(open.id);
      expect(pending.map((r) => r.id)).not.toContain(closed.id);
      const all = (await api().get(`${base()}/requests?status=all`).set(as('adminA')).expect(200)).body as View[];
      expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([open.id, closed.id]));
      await api().get(`${base()}/requests?status=perdido`).set(as('adminA')).expect(400);
    });

    test('para rechazar hay que decir por qué', async () => {
      const req = await created();
      const res = await update('adminA', req.id, { message: ' ', status: 'rejected' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Escribí la respuesta.');
      await update('adminA', req.id, { message: 'No corresponde al barrio', status: 'rejected' }).expect(201);
    });

    test('el vecino escribe pero no cambia el estado', async () => {
      const req = await created();
      const res = await update('ownerA', req.id, { message: 'Lo resuelvo yo', status: 'resolved' });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo la administración cambia el estado de un pedido.');
    });

    test('cerrado, nadie más escribe: se abre uno nuevo', async () => {
      const req = await created();
      await update('adminA', req.id, { message: 'Resuelto', status: 'resolved' }).expect(201);
      for (const who of ['ownerA', 'adminA']) {
        const res = await update(who, req.id, { message: 'Sigue pasando' });
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('El pedido está cerrado: abrí uno nuevo.');
      }
    });

    test('la administración lo puede volver a abrir con un mensaje', async () => {
      const req = await created();
      await update('adminA', req.id, { message: 'Resuelto', status: 'resolved' }).expect(201);
      const res = await update('adminA', req.id, { message: 'El vecino avisó que sigue', status: 'in_progress' });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('in_progress');
    });
  });

  describe('quién ve cada pedido', () => {
    test('el detalle lo ven los residentes de la UF y la administración; otra UF no', async () => {
      const req = await created();
      await detail('cohabA', req.id).expect(200);
      await detail('maintenanceA', req.id).expect(200);
      const res = await detail('owner11', req.id);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El pedido no existe en este barrio.');
      await update('owner11', req.id, { message: 'Hola' }).expect(404);
    });

    test('un pedido que no existe da 404', async () => {
      await detail('adminA', randomUUID()).expect(404);
    });

    test('la administración de otro barrio no ve los pedidos de este', async () => {
      await api().get(`${base()}/requests`).set(as('adminB')).expect(403);
    });

    test('los pedidos y sus respuestas no se editan ni se borran', async () => {
      const req = await created();
      await update('adminA', req.id, { message: 'Visto' }).expect(201);
      await expect(sql(barrioA, "update requests set title = 'Otro' where id = $1", [req.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from request_updates where request_id = $1', [req.id])).rejects.toThrow();
    });
  });

  describe('fotos del pedido', () => {
    const photoAt = (who: string, id: string, position: number, barrio = barrioA) =>
      api().get(`${base(barrio)}/requests/${id}/photos/${position}`).set(as(who)).buffer(true);

    test('el vecino adjunta fotos al abrir el pedido y la administración las ve', async () => {
      const req = await created('ownerA', uf10, { photos: [photoOf(jpeg(1)), photoOf(jpeg(2))] });
      expect(req.photos).toBe(2);
      const second = await photoAt('maintenanceA', req.id, 2).expect(200);
      expect(second.headers['content-type']).toBe('image/jpeg');
      expect(second.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(second.body, jpeg(2))).toBe(0);
      // El que lo escribió y los demás residentes de la UF también.
      expect((await photoAt('cohabA', req.id, 1)).status).toBe(200);
      const audit = (await auditOf('request.create')).find((a) => a.detail.requestId === req.id);
      expect(audit?.detail).toMatchObject({ photos: 2 });
    });

    test('sin fotos el pedido dice 0', async () => {
      expect((await created()).photos).toBe(0);
    });

    test.each([
      ['4 fotos', [1, 2, 3, 4].map((n) => photoOf(jpeg(n))), 'Hasta 3 fotos por pedido'],
      ['algo que no es JPEG', [photoOf(Buffer.from('hola'), 'image/png')], null],
    ])('rechaza %s', async (_, photos, message) => {
      const res = await create('ownerA', { lotId: uf10, ...LEAK, photos });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('un vecino de otra UF y la administración de otro barrio no las ven', async () => {
      const req = await created('ownerA', uf10, { photos: [photoOf(jpeg(3))] });
      expect((await photoAt('owner11', req.id, 1)).status).toBe(404);
      expect((await photoAt('guardA', req.id, 1)).status).toBe(403);
      expect((await photoAt('adminB', req.id, 1)).status).toBe(403);
      expect((await photoAt('adminB', req.id, 1, barrioB)).status).toBe(404);
    });

    test('una foto que no está da 404 y una posición fuera de rango, 400', async () => {
      const req = await created('ownerA', uf10, { photos: [photoOf(jpeg(4))] });
      expect((await photoAt('adminA', req.id, 2)).status).toBe(404);
      expect((await photoAt('adminA', req.id, 4)).status).toBe(400);
    });

    test('una foto no se cambia ni se borra', async () => {
      const req = await created('ownerA', uf10, { photos: [photoOf(jpeg(5))] });
      await expect(sql(barrioA, 'delete from request_photos where request_id = $1', [req.id])).rejects.toThrow();
      await expect(
        sql(barrioA, "update request_photos set content = '\\xffd8ffd9' where request_id = $1", [req.id]),
      ).rejects.toThrow();
    });
  });

  describe('fotos en cada mensaje', () => {
    const photoOfUpdate = (who: string, id: string, updateId: string, position: number) =>
      api().get(`${base()}/requests/${id}/updates/${updateId}/photos/${position}`).set(as(who)).buffer(true);

    test('el vecino y la administración adjuntan fotos al escribir; las ve quien ve el pedido', async () => {
      const req = await created('ownerA', uf10);
      const answer = await update('maintenanceA', req.id, {
        message: 'Así quedó arreglado',
        status: 'in_progress',
        photos: [photoOf(jpeg(6))],
      });
      expect(answer.status).toBe(201);
      const reply = await update('ownerA', req.id, {
        message: 'Sigue goteando, mirá',
        photos: [photoOf(jpeg(7)), photoOf(jpeg(8))],
      });
      expect(reply.status).toBe(201);
      const updates = reply.body.updates as { id: string; photos: number }[];
      expect(updates.map((u) => u.photos)).toEqual([1, 2]);
      const second = await photoOfUpdate('adminA', req.id, updates[1].id, 2).expect(200);
      expect(second.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(second.body, jpeg(8))).toBe(0);
      expect((await photoOfUpdate('cohabA', req.id, updates[0].id, 1)).status).toBe(200);
      const audit = (await auditOf('request.update')).filter((a) => a.detail.requestId === req.id);
      expect(audit.map((a) => a.detail.photos)).toEqual([1, 2]);
    });

    test('más de 3 fotos no se aceptan y el mensaje no se guarda', async () => {
      const req = await created('ownerA', uf10);
      const res = await update('ownerA', req.id, { message: 'Muchas', photos: [1, 2, 3, 4].map((n) => photoOf(jpeg(n))) });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Hasta 3 fotos por mensaje');
      expect((await detail('ownerA', req.id)).body.updates).toEqual([]);
    });

    test('otra UF, otro pedido y la guardia no las ven; no se borran', async () => {
      const req = await created('ownerA', uf10);
      const other = await created('ownerA', uf10);
      const res = await update('ownerA', req.id, { message: 'Con foto', photos: [photoOf(jpeg(9))] });
      const updateId = res.body.updates[0].id as string;
      expect((await photoOfUpdate('owner11', req.id, updateId, 1)).status).toBe(404);
      expect((await photoOfUpdate('guardA', req.id, updateId, 1)).status).toBe(403);
      expect((await photoOfUpdate('adminA', other.id, updateId, 1)).status).toBe(404);
      expect((await photoOfUpdate('adminA', req.id, updateId, 2)).status).toBe(404);
      expect((await photoOfUpdate('adminA', req.id, updateId, 4)).status).toBe(400);
      await expect(
        sql(barrioA, 'delete from request_update_photos where update_id = $1', [updateId]),
      ).rejects.toThrow();
    });
  });

  describe('asignar a una persona', () => {
    const assign = (who: string, id: string, userId: string | null, barrio = barrioA) =>
      api().put(`${base(barrio)}/requests/${id}/assignment`).set(as(who)).send({ userId });
    const assignees = (who: string) => api().get(`${base()}/requests/assignees`).set(as(who));

    test('quién puede atender: la administración, su personal y la intendencia del barrio', async () => {
      const res = await assignees('staffA').expect(200);
      const ids = (res.body as { id: string; fullName: string; role: string }[]).map((p) => p.id);
      expect(ids.sort()).toEqual([users.adminA.id, users.staffA.id, users.maintenanceA.id].sort());
      await assignees('ownerA').expect(403);
      await assignees('guardA').expect(403);
    });

    test('la administración se lo asigna a la intendencia, queda auditado y lo ven todos', async () => {
      const req = await created();
      const res = await assign('adminA', req.id, users.maintenanceA.id).expect(200);
      expect(res.body.assignedTo).toEqual({ userId: users.maintenanceA.id, fullName: expect.any(String) });
      const listed = (await api().get(`${base()}/requests`).set(as('staffA')).expect(200)).body as View[];
      expect(listed.find((r) => r.id === req.id)?.assignedTo).toEqual(res.body.assignedTo);
      expect((await detail('ownerA', req.id).expect(200)).body.assignedTo).toEqual(res.body.assignedTo);
      const [audit] = (await auditOf('request.assign')).slice(-1);
      expect(audit.detail).toEqual({ requestId: req.id, assignedUserId: users.maintenanceA.id });
      expect(audit.actor_user_id).toBe(users.adminA.id);
    });

    test('se cambia y se deja sin asignar: vale lo último', async () => {
      const req = await created();
      await assign('adminA', req.id, users.maintenanceA.id).expect(200);
      expect((await assign('maintenanceA', req.id, users.staffA.id).expect(200)).body.assignedTo.userId).toBe(
        users.staffA.id,
      );
      expect((await assign('staffA', req.id, null).expect(200)).body.assignedTo).toBeNull();
      const [audit] = (await auditOf('request.assign')).slice(-1);
      expect(audit.detail).toEqual({ requestId: req.id });
    });

    test('un pedido nuevo no tiene a nadie asignado', async () => {
      expect((await created()).assignedTo).toBeNull();
    });

    test('solo a quien atiende pedidos en este barrio', async () => {
      const req = await created();
      for (const who of [users.guardA.id, users.ownerA.id, users.adminB.id, randomUUID()]) {
        const res = await assign('adminA', req.id, who).expect(400);
        expect(res.body.message).toBe('Esa persona no atiende pedidos en este barrio.');
      }
    });

    test('los vecinos y la guardia no asignan', async () => {
      const req = await created();
      await assign('ownerA', req.id, users.maintenanceA.id).expect(403);
      await assign('guardA', req.id, users.maintenanceA.id).expect(403);
      await assign('adminB', req.id, users.adminB.id, barrioB).expect(404);
    });

    test('un pedido cerrado no se asigna', async () => {
      const req = await created();
      await update('adminA', req.id, { message: 'Listo', status: 'resolved' }).expect(201);
      const res = await assign('adminA', req.id, users.maintenanceA.id).expect(409);
      expect(res.body.message).toBe('El pedido está cerrado: reabrilo para asignarlo.');
    });
  });
});
