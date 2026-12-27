import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { localToday, addDays } from '../src/authorizations/validity';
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
 * Seguro al día para entrar: cada barrio elige si un empleado o proveedor del padrón sin seguro o
 * ART vigente puede entrar. De fábrica avisa y no frena; con la regla puesta, el puesto no lo deja
 * entrar. A los residentes no les toca.
 */
describe('seguro al día para entrar', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let lotId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = () => `/communities/${barrioA}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    text: string,
    params: unknown[] = [],
  ) =>
    db.withCommunity(
      barrioA,
      async (tx) => (await tx.query<R>(text, params)).rows,
    );

  let dniSeq = 0;
  const dni = () =>
    String(36_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(
      0,
      8,
    );
  const NUMBERS = {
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
  };
  const saveRules = (extra: Record<string, unknown>, who = 'adminA') =>
    api()
      .put(`${base()}/access-rules`)
      .set(as(who))
      .send({ ...NUMBERS, ...extra });

  /** Alguien del padrón con su vínculo y, si se pide, un seguro que vence ese día. */
  const person = async (kind: string, insuranceUntil?: string) => {
    const [p] = await sql(
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrioA, 'Persona ' + unique('s'), dni()],
    );
    await sql(
      'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)',
      [barrioA, lotId, p.id, kind],
    );
    if (insuranceUntil) {
      await sql(
        `insert into insurance_documents (community_id, person_id, valid_until, content_type, content, uploaded_by, uploaded_by_name)
         values ($1, $2, $3, 'application/pdf', '\\x25504446', $4, 'Admin') returning id`,
        [barrioA, p.id, insuranceUntil, users.adminA.id],
      );
    }
    return p.id;
  };
  const enter = (personId: string) =>
    api()
      .post(`${base()}/movements/entries`)
      .set(as('guardA'))
      .send({ personId, lotId });
  const leave = async (entryId: string) =>
    api()
      .post(`${base()}/movements/exits`)
      .set(as('guardA'))
      .send({ entryId })
      .expect(201);

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    Object.assign(users, {
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminA: await createUser(db, {
        role: 'community_admin',
        communityId: barrioA,
      }),
    });
    for (const [name, user] of Object.entries(users))
      tokens[name] = await login(app, user);
    [{ id: lotId }] = await sql(
      'insert into lots (community_id, code) values ($1, $2) returning id',
      [barrioA, unique('S')],
    );
    const gate = await createGate(db, barrioA, 'Acceso Seguro');
    const [post] = await sql(
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Puesto Seguro'],
    );
    await api()
      .post(`${base()}/shifts`)
      .set(as('guardA'))
      .send({ guardPostId: post.id })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('de fábrica no se pide: un empleado con el seguro vencido entra igual', async () => {
    const rules = await api()
      .get(`${base()}/access-rules`)
      .set(as('adminA'))
      .expect(200);
    expect(rules.body.requireInsurance).toBe(false);
    const res = await enter(await person('employee', addDays(today, -3)));
    expect(res.status).toBe(201);
    await leave(res.body.id);
  });

  test('la administración lo pide, queda en la auditoría y no se pierde al guardar otras reglas', async () => {
    const saved = await saveRules({ requireInsurance: true }).expect(200);
    expect(saved.body.requireInsurance).toBe(true);
    const audit = await sql<{ detail: Record<string, unknown> }>(
      "select detail from audit_log where community_id = $1 and action = 'community.rules_update' order by id desc limit 1",
      [barrioA],
    );
    expect(audit[0].detail.changed).toEqual({
      requireInsurance: { from: false, to: true },
    });
    const again = await saveRules({ approvalValidMinutes: 40 }).expect(200);
    expect(again.body.requireInsurance).toBe(true);
    await saveRules({ requireInsurance: 'sí' }).expect(400);
  });

  test('con la regla puesta, un empleado o proveedor sin seguro al día no entra', async () => {
    for (const id of [
      await person('employee'),
      await person('provider', addDays(today, -1)),
    ]) {
      const res = await enter(id);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'insurance_required',
        message: expect.stringContaining('El barrio pide seguro o ART al día'),
      });
    }
    // Con el seguro vigente hoy, entra.
    const ok = await enter(await person('provider', today));
    expect(ok.status).toBe(201);
    await leave(ok.body.id);
  });

  test('un seguro retirado por error no cuenta', async () => {
    const id = await person('employee', addDays(today, 30));
    const [doc] = await sql(
      'select id from insurance_documents where person_id = $1',
      [id],
    );
    await api()
      .post(`${base()}/insurance-documents/${doc.id}/withdraw`)
      .set(as('adminA'))
      .send({ reason: 'Era de otra persona' })
      .expect(201);
    expect((await enter(id)).status).toBe(409);
  });

  test('a los residentes no les toca', async () => {
    const res = await enter(await person('cohabitant'));
    expect(res.status).toBe(201);
    await leave(res.body.id);
  });

  test('el puesto ve que el barrio lo pide al buscar', async () => {
    const res = await api()
      .post(`${base()}/guard/lookup`)
      .set(as('guardA'))
      .send({ query: 'Persona' })
      .expect(200);
    expect(res.body.insuranceRequired).toBe(true);
  });

  test('sin conexión lo anotado se registra igual, marcado para revisar', async () => {
    const id = await person('employee');
    const res = await api()
      .post(`${base()}/movements/offline`)
      .set(as('guardA'))
      .send({
        records: [
          {
            clientId: randomUUID(),
            kind: 'entry',
            occurredAt: new Date().toISOString(),
            lotId,
            personId: id,
            basis: 'registry',
          },
        ],
      })
      .expect(201);
    expect(res.body.results[0]).toMatchObject({
      status: 'flagged',
      message: expect.stringContaining('El barrio pide seguro o ART al día'),
    });
  });

  test('al sacar la regla vuelve a avisar sin frenar', async () => {
    await saveRules({ requireInsurance: false }).expect(200);
    const res = await enter(await person('employee'));
    expect(res.status).toBe(201);
  });
});
