import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/**
 * Invitaciones del barrio: la administración, su personal y el jefe de seguridad ven las
 * invitaciones y autorizaciones de todas las UF. La administración y el jefe de seguridad anulan
 * una con motivo y le ponen una hora propia de toque de queda, que manda sobre las demás.
 */
describe('invitaciones del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf40: string;
  let uf41: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const persons: Record<string, string> = {};
  const today = localToday();
  type Body = Record<string, unknown>;
  type Item = Body & { id: string };

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  let dniSeq = 0;
  const dni = () => String(43_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const resident = async (who: string, lotId: string, fullName: string) => {
    users[who] = await createUser(db, { role: 'owner', communityId: barrioA });
    [{ id: persons[who] }] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrioA, fullName, users[who].id],
    );
    await sql(barrioA, "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')", [
      barrioA,
      lotId,
      persons[who],
    ]);
  };
  const invited = async (who: string, lotId: string, extra: Body = {}) => {
    const res = await api()
      .post(`${base()}/lots/${lotId}/authorizations`)
      .set(as(who))
      .send({ kind: 'single', guestName: 'Invitada ' + unique('i'), guestDocument: dni(), date: today, ...extra });
    expect(res.status).toBe(201);
    return res.body as Item & { guestName: string; guestDocument: string };
  };
  const list = (who: string, query = '') => api().get(`${base()}/authorizations${query}`).set(as(who));
  const listed = async (who: string, query = '') => (await list(who, query).expect(200)).body as Item[];
  const revoke = (who: string, id: string, body: Body = { reason: 'Lo pidió el consorcio' }, barrio = barrioA) =>
    api().post(`${base(barrio)}/authorizations/${id}/administration-revoke`).set(as(who)).send(body);
  const setCurfew = (who: string, id: string, curfewTime: string | null) =>
    api().put(`${base()}/authorizations/${id}/curfew`).set(as(who)).send({ curfewTime });
  const auditOf = (action: string) =>
    sql<{ entity_id: string; detail: Body }>(barrioA, 'select entity_id, detail from audit_log where action = $1 order by id', [action]);

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    [{ id: uf40 }] = await sql(barrioA, "insert into lots (community_id, code) values ($1, '40') returning id", [barrioA]);
    [{ id: uf41 }] = await sql(barrioA, "insert into lots (community_id, code) values ($1, '41') returning id", [barrioA]);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    await resident('ownerA', uf40, 'Olga Cuarenta');
    await resident('owner41', uf41, 'Pedro Cuarentayuno');
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso Invitaciones');
    const [post] = await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioA,
      gate,
      'Puesto Invitaciones',
    ]);
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('la lista', () => {
    test('la administración ve las invitaciones vigentes de todas las UF, con quién invitó', async () => {
      const a = await invited('ownerA', uf40);
      const b = await invited('owner41', uf41, { kind: 'permanent', category: 'employee', weekdays: [1, 2, 3, 4, 5, 6, 7], timeFrom: '08:00', timeUntil: '18:00', date: undefined });
      const rows = await listed('adminA');
      const mineA = rows.find((r) => r.id === a.id);
      expect(mineA).toMatchObject({
        lotCode: '40',
        guestName: a.guestName,
        guestDocument: a.guestDocument,
        kind: 'single',
        createdByName: 'Olga Cuarenta',
        state: 'valid',
        revokedAt: null,
        revokeReason: null,
        curfewTime: null,
      });
      expect(rows.find((r) => r.id === b.id)).toMatchObject({ lotCode: '41', kind: 'permanent', createdByName: 'Pedro Cuarentayuno' });
    });

    test('se busca por nombre, documento o UF', async () => {
      const a = await invited('ownerA', uf40, { guestName: 'Buscada Rarísima' });
      expect((await listed('adminA', '?q=rarísima')).map((r) => r.id)).toEqual([a.id]);
      expect((await listed('adminA', `?q=${a.guestDocument}`)).map((r) => r.id)).toEqual([a.id]);
      const byLot = await listed('adminA', '?q=41');
      expect(byLot.length).toBeGreaterThan(0);
      expect(byLot.every((r) => r.lotCode === '41')).toBe(true);
    });

    test('las anuladas y vencidas salen solo al pedir todas', async () => {
      const gone = await invited('ownerA', uf40);
      await api().post(`${base()}/authorizations/${gone.id}/revoke`).set(as('ownerA')).expect(200);
      expect((await listed('adminA')).map((r) => r.id)).not.toContain(gone.id);
      const all = await listed('adminA', '?estado=todas');
      expect(all.find((r) => r.id === gone.id)).toMatchObject({ state: 'revoked' });
    });

    test('la ven el personal y el jefe de seguridad; no la guardia ni los vecinos; otro barrio no ve nada', async () => {
      await list('staffA').expect(200);
      await list('chiefA').expect(200);
      await list('guardA').expect(403);
      await list('ownerA').expect(403);
      await list('adminB').expect(403);
      const other = await api().get(`${base(barrioB)}/authorizations?estado=todas`).set(as('adminB')).expect(200);
      expect(other.body).toEqual([]);
    });
  });

  describe('anular con motivo', () => {
    test('la administración la anula: el QR deja de valer y el vecino ve quién y por qué', async () => {
      const a = await invited('ownerA', uf40);
      const res = await revoke('adminA', a.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'revoked', revokeReason: 'Lo pidió el consorcio', revokedByName: 'Usuario de Prueba' });
      const seen = (await api().get(`${base()}/lots/${uf40}/authorizations`).set(as('ownerA')).expect(200)).body as Item[];
      expect(seen.find((r) => r.id === a.id)).toMatchObject({ state: 'revoked', revokeReason: 'Lo pidió el consorcio' });
      const entry = await api()
        .post(`${base()}/movements/entries`)
        .set(as('guardA'))
        .send({ authorizationId: a.id, lotId: uf40, visitor: { fullName: a.guestName, documentNumber: a.guestDocument } });
      expect(entry.status).toBeGreaterThanOrEqual(400);
      const [audit] = (await auditOf('authorization.revoke')).filter((x) => x.entity_id === a.id);
      expect(audit.detail).toMatchObject({ byAdministration: true, reason: 'Lo pidió el consorcio', lotId: uf40 });
    });

    test('el jefe de seguridad también; el personal no; pide motivo y se anula una vez', async () => {
      const a = await invited('ownerA', uf40);
      await revoke('staffA', a.id).expect(403);
      const noReason = await revoke('chiefA', a.id, {});
      expect(noReason.status).toBe(400);
      expect(noReason.body.errors[0]).toMatchObject({ field: 'reason', message: 'Escribí por qué la anulás.' });
      await revoke('chiefA', a.id).expect(201);
      const again = await revoke('adminA', a.id);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa autorización ya estaba anulada.');
      await revoke('adminB', a.id, { reason: 'x' }, barrioB).expect(404);
    });
  });

  describe('toque de queda propio', () => {
    const rules = (curfew: Body) =>
      api()
        .put(`${base()}/access-rules`)
        .set(as('adminA'))
        .send({
          consultationTimeoutSeconds: 60,
          invitationMarginHours: 3,
          maxInvitationDays: 30,
          deliveryStayMinutes: 60,
          serviceStayMinutes: 240,
          consultationAnswerMinutes: 10,
          approvalValidMinutes: 30,
          eventEarlyEntryMinutes: 60,
    rejectionHours: 12,
    parcelHistoryDays: 30,
    insuranceNoticeDays: 15,
    movementPhotoDays: 3650,
          curfew: { visit: null, delivery: null, service: null, provider: null, employee: null, ...curfew },
        });

    test('la hora de la invitación manda sobre la del tipo y la de la UF', async () => {
      await rules({ visit: '20:00' }).expect(200);
      const a = await invited('ownerA', uf40);
      const res = await setCurfew('adminA', a.id, '02:30');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ curfewTime: '02:30' });
      const entry = await api()
        .post(`${base()}/movements/entries`)
        .set(as('guardA'))
        .send({ authorizationId: a.id, lotId: uf40, visitor: { fullName: a.guestName, documentNumber: a.guestDocument } });
      expect(entry.status).toBe(201);
      const [expected] = await sql<{ at: Date }>(barrioA, "select curfew_start(occurred_at, '02:30'::time) as at from movements where id = $1", [
        entry.body.id,
      ]);
      expect(entry.body.curfewAt).toBe(expected.at.toISOString());
      const [audit] = (await auditOf('authorization.curfew')).filter((x) => x.entity_id === a.id);
      expect(audit.detail).toMatchObject({ curfewTime: '02:30', lotId: uf40 });
    });

    test('vacía se le saca; tiene que ser entre las 12:00 y las 05:00; solo administración y jefe', async () => {
      const a = await invited('ownerA', uf40);
      await setCurfew('chiefA', a.id, '23:00').expect(200);
      expect((await setCurfew('adminA', a.id, null).expect(200)).body.curfewTime).toBeNull();
      expect((await setCurfew('adminA', a.id, '09:00')).status).toBe(400);
      await setCurfew('staffA', a.id, '23:00').expect(403);
      await setCurfew('ownerA', a.id, '23:00').expect(403);
    });

    test('una anulada no se cambia', async () => {
      const a = await invited('ownerA', uf40, { date: addDays(today, 1) });
      await revoke('adminA', a.id).expect(201);
      const res = await setCurfew('adminA', a.id, '23:00');
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa autorización está anulada.');
    });
  });
});
