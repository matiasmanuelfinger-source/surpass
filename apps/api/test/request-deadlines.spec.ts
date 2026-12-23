import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { PushMessage, PushService } from '../src/push/push.service';
import { StaffAlerts } from '../src/push/staff-alerts';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Plazos de respuesta de los pedidos y reclamos: la administración fija, por tipo, en cuántas horas
 * hay que contestar por primera vez. Un pedido sin respuesta de quien lo atiende pasado el plazo
 * figura atrasado en la bandeja y avisa una vez al teléfono de quien lo tiene asignado (o, sin
 * asignar, de quienes atienden pedidos). El vecino no ve el plazo.
 */
describe('plazos de respuesta de los pedidos', () => {
  let app: INestApplication;
  let db: Database;
  let alerts: StaffAlerts;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let personId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const sent: { userIds: string[]; message: PushMessage }[] = [];

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const save = (who: string, hours: Record<string, number | null>, barrio = barrioA) =>
    api().put(`${base(barrio)}/requests/response-deadlines`).set(as(who)).send({ hours });
  const NONE = { maintenance: null, security: null, administration: null, neighbors: null, other: null };

  /** Un pedido cargado en la base con la hora en que se abrió. */
  const opened = async (category: string, hoursAgo: number) =>
    (
      await sql(
        barrioA,
        `insert into requests (community_id, lot_id, category, title, description, created_by, person_id,
                               created_by_name, created_at)
         values ($1, $2, $3, $4, 'Detalle', $5, $6, 'Olga Titular', now() - make_interval(hours => $7))
         returning id`,
        [barrioA, uf10, category, `Pedido ${category} ${Math.random()}`, users.ownerA.id, personId, hoursAgo],
      )
    )[0].id;
  const inbox = async () =>
    (await api().get(`${base()}/requests`).set(as('adminA')).expect(200)).body as {
      id: string;
      dueAt: string | null;
      overdue: boolean;
    }[];
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const sweep = async () => {
    sent.length = 0;
    await alerts.sweep();
    await flush();
    return sent.filter((s) => s.message.tag?.startsWith('guardia-pedido-') && s.message.url?.startsWith(`/b/${barrioA}/`));
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    alerts = app.get(StaffAlerts);
    jest.spyOn(app.get(PushService), 'notify').mockImplementation(async (userIds, message) => {
      sent.push({ userIds, message });
    });
    barrioA = await createCommunity(db, { name: 'Barrio de los Plazos' });
    barrioB = await createCommunity(db);
    [{ id: uf10 }] = await sql(barrioA, "insert into lots (community_id, code) values ($1, '10') returning id", [barrioA]);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      maintenanceA: await createUser(db, { role: 'maintenance', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    [{ id: personId }] = await sql(
      barrioA,
      "insert into persons (community_id, full_name, user_id) values ($1, 'Olga Titular', $2) returning id",
      [barrioA, users.ownerA.id],
    );
    await sql(barrioA, "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')", [
      barrioA,
      uf10,
      personId,
    ]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('fijar los plazos', () => {
    afterEach(async () => {
      await save('adminA', NONE).expect(200);
    });

    test('de fábrica no hay plazos; quien atiende pedidos los lee', async () => {
      const res = await api().get(`${base()}/requests/response-deadlines`).set(as('maintenanceA'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ hours: NONE });
    });

    test('la administración los fija por tipo y queda en la auditoría', async () => {
      const res = await save('adminA', { ...NONE, security: 2, maintenance: 48 });
      expect(res.status).toBe(200);
      expect(res.body.hours).toEqual({ ...NONE, security: 2, maintenance: 48 });
      const read = await api().get(`${base()}/requests/response-deadlines`).set(as('staffA')).expect(200);
      expect(read.body.hours.security).toBe(2);
      const audit = await sql<{ detail: Record<string, unknown> }>(
        barrioA,
        "select detail from audit_log where action = 'request.deadlines' order by id desc limit 1",
      );
      expect(audit[0].detail).toEqual({ changed: { deadline_security: { from: null, to: 2 }, deadline_maintenance: { from: null, to: 48 } } });
    });

    test.each([
      ['cero horas', 0],
      ['más de 30 días', 721],
      ['horas con decimales', 1.5],
    ])('no acepta %s', async (_, value) => {
      const res = await save('adminA', { ...NONE, security: value });
      expect(res.status).toBe(400);
    });

    test('el personal, la intendencia, la guardia y otro barrio no los cambian', async () => {
      await save('staffA', NONE).expect(403);
      await save('maintenanceA', NONE).expect(403);
      await save('guardA', NONE).expect(403);
      await save('adminB', NONE).expect(403);
      await api().get(`${base()}/requests/response-deadlines`).set(as('guardA')).expect(403);
    });
  });

  describe('en la bandeja', () => {
    beforeAll(async () => {
      await save('adminA', { ...NONE, security: 2, maintenance: 48 }).expect(200);
    });
    afterAll(async () => {
      await save('adminA', NONE).expect(200);
    });

    test('un pedido sin respuesta pasado el plazo figura atrasado; uno en plazo, no', async () => {
      const late = await opened('security', 3);
      const onTime = await opened('maintenance', 3);
      const noRule = await opened('neighbors', 100);
      const rows = await inbox();
      const of = (id: string) => rows.find((r) => r.id === id)!;
      expect(of(late)).toMatchObject({ overdue: true });
      expect(new Date(of(late).dueAt!).getTime()).toBeLessThan(Date.now());
      expect(of(onTime)).toMatchObject({ overdue: false });
      expect(new Date(of(onTime).dueAt!).getTime()).toBeGreaterThan(Date.now());
      expect(of(noRule)).toMatchObject({ dueAt: null, overdue: false });
    });

    test('con la primera respuesta de quien lo atiende deja de estar atrasado', async () => {
      const late = await opened('security', 5);
      await api()
        .post(`${base()}/requests/${late}/updates`)
        .set(as('ownerA'))
        .send({ message: '¿Alguien lo vio?' })
        .expect(201);
      expect((await inbox()).find((r) => r.id === late)).toMatchObject({ overdue: true });
      await api()
        .post(`${base()}/requests/${late}/updates`)
        .set(as('maintenanceA'))
        .send({ message: 'Ya mandamos a la guardia' })
        .expect(201);
      expect((await inbox()).find((r) => r.id === late)).toMatchObject({ overdue: false });
    });

    test('el vecino no ve el plazo', async () => {
      const late = await opened('security', 4);
      const mine = (await api().get(`${base()}/requests/mine`).set(as('ownerA')).expect(200)).body as Record<string, unknown>[];
      const row = mine.find((r) => r.id === late)!;
      expect(row).not.toHaveProperty('dueAt');
      expect(row).not.toHaveProperty('overdue');
      const detail = await api().get(`${base()}/requests/${late}`).set(as('ownerA')).expect(200);
      expect(detail.body).not.toHaveProperty('overdue');
    });
  });

  describe('aviso al teléfono', () => {
    beforeAll(async () => {
      await save('adminA', { ...NONE, administration: 1 }).expect(200);
    });
    afterAll(async () => {
      await save('adminA', NONE).expect(200);
    });

    test('a quien lo tiene asignado, una sola vez', async () => {
      const late = await opened('administration', 2);
      await api()
        .put(`${base()}/requests/${late}/assignment`)
        .set(as('adminA'))
        .send({ userId: users.maintenanceA.id })
        .expect(200);
      const first = (await sweep()).filter((s) => s.message.url === `/b/${barrioA}/pedidos/${late}`);
      expect(first).toHaveLength(1);
      expect(first[0].userIds).toEqual([users.maintenanceA.id]);
      expect(first[0].message).toMatchObject({ topic: 'requests' });
      expect(first[0].message.title).toBe('Pedido sin responder: UF 10');
      expect((await sweep()).filter((s) => s.message.url === `/b/${barrioA}/pedidos/${late}`)).toEqual([]);
    });

    test('sin asignar, a quienes atienden pedidos en el barrio', async () => {
      const late = await opened('administration', 3);
      const first = (await sweep()).filter((s) => s.message.url === `/b/${barrioA}/pedidos/${late}`);
      expect(first).toHaveLength(1);
      expect(first[0].userIds.sort()).toEqual([users.adminA.id, users.staffA.id, users.maintenanceA.id].sort());
    });

    test('uno cerrado o ya respondido no avisa', async () => {
      const answered = await opened('administration', 3);
      await api()
        .post(`${base()}/requests/${answered}/updates`)
        .set(as('staffA'))
        .send({ message: 'Lo vemos' })
        .expect(201);
      const closed = await opened('administration', 3);
      await api()
        .post(`${base()}/requests/${closed}/updates`)
        .set(as('staffA'))
        .send({ message: 'Resuelto', status: 'resolved' })
        .expect(201);
      const urls = (await sweep()).map((s) => s.message.url);
      expect(urls).not.toContain(`/b/${barrioA}/pedidos/${answered}`);
      expect(urls).not.toContain(`/b/${barrioA}/pedidos/${closed}`);
    });
  });
});
