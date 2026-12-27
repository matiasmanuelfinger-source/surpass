import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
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
 * Toque de queda: cada barrio fija desde qué hora no puede seguir adentro cada tipo de visita
 * (visitas, delivery, servicios, proveedores y empleados de las UF), y la administración puede
 * fijarle una hora propia a una persona del padrón. La hora queda fija al entrar y el puesto ve
 * quién la pasó. El toque de queda corre hasta las 6 de la mañana.
 */
describe('toque de queda', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let postA: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Row = Record<string, unknown> & { id: string };
  type Inside = Record<string, unknown> & { entryId: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(34_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async () =>
    (
      await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, unique('Q')])
    )[0].id;
  const newPerson = async (fullName: string, documentNumber: string | null = null) =>
    (
      await sql(
        barrioA,
        'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
        [barrioA, fullName, documentNumber],
      )
    )[0].id;
  const link = (lotId: string, personId: string, kind: string) =>
    sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      lotId,
      personId,
      kind,
    ]);
  /** UF nueva con su titular, para que cada prueba use la suya. */
  const freshLot = async () => {
    const lotId = await newLot();
    const ownerId = await newPerson('Titular ' + unique('t'));
    await link(lotId, ownerId, 'owner');
    return { lotId, ownerId };
  };

  const rulesPath = (barrio = barrioA) => `${base(barrio)}/access-rules`;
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
  const NO_CURFEW = { visit: null, delivery: null, service: null, provider: null, employee: null };
  const saveCurfew = (curfew: Record<string, string | null>, who = 'adminA', barrio = barrioA) =>
    api()
      .put(rulesPath(barrio))
      .set(as(who))
      .send({ ...NUMBERS, curfew: { ...NO_CURFEW, ...curfew } });

  const enter = (body: Record<string, unknown>) =>
    api().post(`${base()}/movements/entries`).set(as('guardA')).send(body);
  const inside = async () =>
    (await api().get(`${base()}/movements/inside`).set(as('guardA')).expect(200)).body as Inside[];
  /** La hora de comienzo del toque de queda para un ingreso, calculada por la base. */
  const expectedCurfew = async (entryId: string, start: string) =>
    (
      await sql<{ at: Date }>(
        barrioA,
        'select curfew_start(occurred_at, $2::time) as at from movements where id = $1',
        [entryId, start],
      )
    )[0].at.toISOString();
  const curfewOf = async (start: string, enteredAt: string) =>
    (
      await db.query<{ at: Date }>('select curfew_start($1::timestamptz, $2::time) as at', [enteredAt, start])
    ).rows[0].at.toISOString();

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso Toque');
    postA = (
      await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
        barrioA,
        gate,
        'Puesto Toque',
      ])
    )[0].id;
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: postA }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('la hora en que empieza', () => {
    // Argentina está en UTC-3: las 10:00 de Buenos Aires son las 13:00 UTC.
    test.each([
      ['entra de día, antes de la hora', '2026-12-19T10:00:00-03:00', '20:00', '2026-12-19T23:00:00.000Z'],
      ['entra pasada la hora, a la noche', '2026-12-19T21:30:00-03:00', '20:00', '2026-12-19T23:00:00.000Z'],
      [
        'entra de madrugada: cuenta la noche anterior',
        '2026-12-20T02:00:00-03:00',
        '20:00',
        '2026-12-19T23:00:00.000Z',
      ],
      [
        'una hora pasada la medianoche cae al día siguiente',
        '2026-12-19T22:00:00-03:00',
        '02:00',
        '2026-12-20T05:00:00.000Z',
      ],
      [
        'entra a las 3 con toque desde las 2: ya empezó',
        '2026-12-20T03:00:00-03:00',
        '02:00',
        '2026-12-20T05:00:00.000Z',
      ],
      ['a las 6 empieza otro día', '2026-12-20T06:00:00-03:00', '20:00', '2026-12-20T23:00:00.000Z'],
    ])('%s', async (_name, enteredAt, start, expected) => {
      expect(await curfewOf(start, enteredAt)).toBe(expected);
    });
  });

  describe('reglas del barrio', () => {
    test('de fábrica ningún tipo de visita tiene toque de queda', async () => {
      const barrio = await createCommunity(db);
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      const res = await api()
        .get(rulesPath(barrio))
        .set({ Authorization: `Bearer ${await login(app, admin)}` });
      expect(res.status).toBe(200);
      expect(res.body.curfew).toEqual(NO_CURFEW);
    });

    test('la administración fija la hora de cada tipo y la vuelve a leer', async () => {
      const res = await saveCurfew({ provider: '20:00', service: '19:30', employee: '18:00' });
      expect(res.status).toBe(200);
      expect(res.body.curfew).toEqual({ ...NO_CURFEW, provider: '20:00', service: '19:30', employee: '18:00' });
      const again = await api().get(rulesPath()).set(as('adminA')).expect(200);
      expect(again.body.curfew).toEqual(res.body.curfew);
      // Lo demás de las reglas no cambia.
      expect(again.body.rules).toEqual(NUMBERS);
    });

    test('sin toque de queda en el pedido, el que estaba queda como estaba', async () => {
      await saveCurfew({ delivery: '23:00' }).expect(200);
      const res = await api().put(rulesPath()).set(as('adminA')).send(NUMBERS);
      expect(res.status).toBe(200);
      expect(res.body.curfew.delivery).toBe('23:00');
      await saveCurfew({}).expect(200);
    });

    test('el cambio queda en la auditoría', async () => {
      await saveCurfew({}).expect(200);
      await saveCurfew({ visit: '01:00' }).expect(200);
      const [last] = await sql<{ detail: { changed: Record<string, unknown> } }>(
        barrioA,
        "select detail from audit_log where action = 'community.rules_update' order by id desc limit 1",
      );
      expect(last.detail.changed).toEqual({ curfewVisit: { from: null, to: '01:00' } });
      await saveCurfew({}).expect(200);
    });

    test.each([
      ['9:00', 'Escribí la hora como 20:00'],
      ['25:00', 'Escribí la hora como 20:00'],
      ['10:00', 'El toque de queda empieza entre las 12:00 y las 05:00'],
      ['05:30', 'El toque de queda empieza entre las 12:00 y las 05:00'],
    ])('la hora «%s» no se acepta', async (value, message) => {
      const res = await saveCurfew({ visit: value });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field: 'curfew.visit', message }]);
    });

    test('un tipo que no existe no se acepta', async () => {
      const res = await api()
        .put(rulesPath())
        .set(as('adminA'))
        .send({ ...NUMBERS, curfew: { ...NO_CURFEW, resident: '20:00' } });
      expect(res.status).toBe(400);
    });

    test('la guardia lee las horas del toque de queda de su barrio', async () => {
      await saveCurfew({ provider: '20:00' }).expect(200);
      const res = await api().get(`${base()}/guard/curfew`).set(as('guardA'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ...NO_CURFEW, provider: '20:00' });
      await saveCurfew({}).expect(200);
    });

    test.each(['ownerA', 'guardB'])('%s no lee el toque de queda del puesto', async (who) => {
      await api().get(`${base()}/guard/curfew`).set(as(who)).expect(403);
    });

    test('la guardia no cambia las reglas', async () => {
      await saveCurfew({ visit: '22:00' }, 'guardA').expect(403);
    });
  });

  describe('una hora propia para una persona del padrón', () => {
    test('la administración le pone hora a una empleada de una UF y la vuelve a leer', async () => {
      const personId = await newPerson('Marta Empleada');
      const res = await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '17:30' });
      expect(res.status).toBe(200);
      expect(res.body.curfewTime).toBe('17:30');
      const read = await api().get(`${base()}/persons/${personId}`).set(as('adminA')).expect(200);
      expect(read.body.curfewTime).toBe('17:30');
    });

    test('vacía se le saca', async () => {
      const personId = await newPerson('Sin Toque');
      await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '18:00' }).expect(200);
      const res = await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '' });
      expect(res.status).toBe(200);
      expect(res.body.curfewTime).toBeNull();
    });

    test('una hora de la mañana no se acepta', async () => {
      const personId = await newPerson('Hora Mala');
      const res = await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '08:00' });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([
        { field: 'curfewTime', message: 'El toque de queda empieza entre las 12:00 y las 05:00' },
      ]);
    });

    test('la ficha de la UF la muestra junto a la persona', async () => {
      const lotId = await newLot();
      const personId = await newPerson('Jardinero de la UF');
      await link(lotId, personId, 'employee');
      await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '18:30' }).expect(200);
      const res = await api().get(`${base()}/lots/${lotId}`).set(as('adminA')).expect(200);
      expect((res.body.residents as Row[]).find((r) => r.personId === personId)).toMatchObject({ curfewTime: '18:30' });
    });

    test('la guardia la ve al buscar a la persona', async () => {
      const document = dni();
      const personId = await newPerson('Buscada Con Toque', document);
      await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '19:00' }).expect(200);
      const res = await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query: document }).expect(200);
      expect((res.body.persons as Row[]).find((p) => p.personId === personId)).toMatchObject({ curfewTime: '19:00' });
    });
  });

  describe('una hora propia para una UF', () => {
    test('la administración la fija y la quita; tiene que estar entre las 12:00 y las 05:00', async () => {
      const { lotId } = await freshLot();
      const bad = await api().patch(`${base()}/lots/${lotId}`).set(as('adminA')).send({ curfewTime: '09:00' });
      expect(bad.status).toBe(400);
      expect(bad.body.errors).toEqual([
        { field: 'curfewTime', message: 'El toque de queda empieza entre las 12:00 y las 05:00' },
      ]);
      await api().patch(`${base()}/lots/${lotId}`).set(as('adminA')).send({ curfewTime: '21:00' }).expect(200);
      const cleared = await api().patch(`${base()}/lots/${lotId}`).set(as('adminA')).send({ curfewTime: '' });
      expect(cleared.body.curfewTime).toBeNull();
      const audit = await sql<{ detail: Record<string, unknown> }>(
        barrioA,
        "select detail from audit_log where action = 'lot.update' and entity_id = $1 order by id",
        [lotId],
      );
      expect(audit.at(-1)?.detail).toMatchObject({ changed: ['curfewTime'] });
    });

    test('la guardia no la cambia', async () => {
      const { lotId } = await freshLot();
      await api().patch(`${base()}/lots/${lotId}`).set(as('guardA')).send({ curfewTime: '21:00' }).expect(403);
    });
  });

  describe('al entrar', () => {
    afterEach(async () => {
      await saveCurfew({}).expect(200);
    });

    test('un proveedor queda con la hora del toque de queda de los proveedores', async () => {
      await saveCurfew({ provider: '20:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      const res = await enter({
        visitor: { fullName: 'Plomero Con Hora', documentNumber: dni() },
        lotId,
        category: 'provider',
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
      expect(res.body.curfewAt).toBe(await expectedCurfew(res.body.id, '20:00'));
      const row = (await inside()).find((m) => m.entryId === res.body.id);
      expect(row).toMatchObject({ curfewAt: res.body.curfewAt, pastCurfew: expect.any(Boolean) });
    });

    test('un tipo sin toque de queda entra sin hora', async () => {
      await saveCurfew({ provider: '20:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      const res = await enter({
        visitor: { fullName: 'Visita Sin Hora', documentNumber: dni() },
        lotId,
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
      expect(res.body.curfewAt).toBeNull();
      expect((await inside()).find((m) => m.entryId === res.body.id)).toMatchObject({
        curfewAt: null,
        pastCurfew: false,
      });
    });

    test('la hora propia de la persona manda sobre la de su tipo', async () => {
      await saveCurfew({ employee: '21:00' }).expect(200);
      const lotId = await newLot();
      const personId = await newPerson('Empleada Con Hora', dni());
      await link(lotId, personId, 'employee');
      await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '17:00' }).expect(200);
      const res = await enter({ personId, lotId });
      expect(res.status).toBe(201);
      expect(res.body.category).toBe('employee');
      expect(res.body.curfewAt).toBe(await expectedCurfew(res.body.id, '17:00'));
    });

    /**
     * Una hora de toque de queda que todavía no llegó esta noche, así el evento puede seguir en pie y
     * terminar antes o después. Con una hora fija (20:00) las pruebas fallaban de noche: el toque ya
     * había pasado y el evento también. Entre las 05:00 y las 06:00 no queda ninguna por llegar.
     */
    const curfewAhead = async () => {
      const [row] = await sql<{ at: string | null }>(
        barrioA,
        `select t.at from unnest(array['20:00', '23:30', '02:00', '04:59']) with ordinality as t (at, n)
          where curfew_start(now(), t.at::time) > now() + interval '5 minutes' order by t.n limit 1`,
      );
      expect(row.at).not.toBeNull();
      return row.at as string;
    };

    /** Evento en la UF, armado por su titular, que termina a la hora que diga `endsSql` (SQL sobre la base). */
    const eventGuest = async (endsSql: string) => {
      const { lotId, ownerId } = await freshLot();
      const [event] = await sql(
        barrioA,
        `insert into events (community_id, lot_id, title, starts_at, ends_at, created_by_user_id, created_by_person_id, created_by_name)
         values ($1, $2, 'Cumpleaños', now() - interval '1 hour', ${endsSql}, $3, $4, 'Titular') returning id`,
        [barrioA, lotId, users.adminA.id, ownerId],
      );
      const documentNumber = dni();
      const [guest] = await sql(
        barrioA,
        'insert into event_guests (community_id, event_id, full_name, document_number, created_by) values ($1, $2, $3, $4, $5) returning id',
        [barrioA, event.id, 'Invitada Al Cumple', documentNumber, users.adminA.id],
      );
      return { lotId, eventId: event.id, guestId: guest.id, documentNumber };
    };

    test('un invitado a un evento no tiene toque de queda hasta que el evento termina', async () => {
      const at = await curfewAhead();
      await saveCurfew({ visit: at }).expect(200);
      const g = await eventGuest(`curfew_start(now(), '${at}'::time) + interval '3 hours'`);
      const res = await enter({
        visitor: { fullName: 'Invitada Al Cumple', documentNumber: g.documentNumber },
        lotId: g.lotId,
        eventGuestId: g.guestId,
      });
      expect(res.status).toBe(201);
      const [event] = await sql<{ ends: Date }>(barrioA, 'select ends_at as ends from events where id = $1', [g.eventId]);
      expect(res.body.curfewAt).toBe(event.ends.toISOString());
    });

    test('si el evento termina antes, rige el toque de queda de siempre', async () => {
      const at = await curfewAhead();
      await saveCurfew({ visit: at }).expect(200);
      const g = await eventGuest(`least(curfew_start(now(), '${at}'::time) - interval '1 minute', now() + interval '1 hour')`);
      const res = await enter({
        visitor: { fullName: 'Invitada Al Cumple', documentNumber: g.documentNumber },
        lotId: g.lotId,
        eventGuestId: g.guestId,
      });
      expect(res.status).toBe(201);
      expect(res.body.curfewAt).toBe(await expectedCurfew(res.body.id, at));
    });

    test('un residente nunca tiene toque de queda, aunque tenga hora propia', async () => {
      const lotId = await newLot();
      const personId = await newPerson('Residente Libre', dni());
      await link(lotId, personId, 'owner');
      await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '20:00' }).expect(200);
      const res = await enter({ personId, lotId });
      expect(res.status).toBe(201);
      expect(res.body.category).toBe('resident');
      expect(res.body.curfewAt).toBeNull();
    });

    test('las visitas de una UF con hora propia quedan con esa hora, aunque su tipo no tenga', async () => {
      const { lotId, ownerId } = await freshLot();
      const set = await api().patch(`${base()}/lots/${lotId}`).set(as('adminA')).send({ curfewTime: '19:30' });
      expect(set.status).toBe(200);
      expect(set.body.curfewTime).toBe('19:30');
      expect((await api().get(`${base()}/lots/${lotId}`).set(as('adminA'))).body.curfewTime).toBe('19:30');
      const res = await enter({
        visitor: { fullName: 'Visita De UF Con Hora', documentNumber: dni() },
        lotId,
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
      expect(res.body.curfewAt).toBe(await expectedCurfew(res.body.id, '19:30'));
    });

    test('la hora de la UF manda sobre la del tipo, y la de la persona sobre la de la UF', async () => {
      await saveCurfew({ provider: '22:00', employee: '22:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      await api().patch(`${base()}/lots/${lotId}`).set(as('adminA')).send({ curfewTime: '20:00' }).expect(200);
      const provider = await enter({
        visitor: { fullName: 'Proveedor De UF', documentNumber: dni() },
        lotId,
        category: 'provider',
        approval: { answeredByPersonId: ownerId },
      }).expect(201);
      expect(provider.body.curfewAt).toBe(await expectedCurfew(provider.body.id, '20:00'));
      const personId = await newPerson('Empleada Con Hora Propia', dni());
      await link(lotId, personId, 'employee');
      await api().patch(`${base()}/persons/${personId}`).set(as('adminA')).send({ curfewTime: '18:00' }).expect(200);
      const employee = await enter({ personId, lotId }).expect(201);
      expect(employee.body.curfewAt).toBe(await expectedCurfew(employee.body.id, '18:00'));
    });

    test('un residente de una UF con hora propia no tiene toque de queda', async () => {
      const { lotId, ownerId } = await freshLot();
      await api().patch(`${base()}/lots/${lotId}`).set(as('adminA')).send({ curfewTime: '20:00' }).expect(200);
      const res = await enter({ personId: ownerId, lotId }).expect(201);
      expect(res.body.category).toBe('resident');
      expect(res.body.curfewAt).toBeNull();
    });

    test('cambiar la regla después no cambia la hora de quien ya entró', async () => {
      await saveCurfew({ service: '20:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      const res = await enter({
        visitor: { fullName: 'Jardinero Fijo', documentNumber: dni() },
        lotId,
        category: 'service',
        approval: { answeredByPersonId: ownerId },
      }).expect(201);
      await saveCurfew({ service: '22:00' }).expect(200);
      expect((await inside()).find((m) => m.entryId === res.body.id)?.curfewAt).toBe(res.body.curfewAt);
    });

    test('lo anotado sin conexión también queda con su hora', async () => {
      await saveCurfew({ service: '20:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      const res = await api()
        .post(`${base()}/movements/offline`)
        .set(as('guardA'))
        .send({
          records: [
            {
              clientId: randomUUID(),
              kind: 'entry',
              occurredAt: new Date(Date.now() - 200).toISOString(),
              lotId,
              basis: 'phone',
              answeredByPersonId: ownerId,
              category: 'service',
              visitor: { fullName: 'Sin Conexión', documentNumber: dni() },
            },
          ],
        });
      expect(res.status).toBe(201);
      expect(res.body.results[0]).toMatchObject({ status: 'recorded' });
      const movementId = res.body.results[0].movementId as string;
      const [row] = await sql<{ curfew_at: Date | null }>(barrioA, 'select curfew_at from movements where id = $1', [
        movementId,
      ]);
      expect(row.curfew_at?.toISOString()).toBe(await expectedCurfew(movementId, '20:00'));
    });

    test('sin conexión, el invitado a un evento también queda con la hora del final del evento', async () => {
      const at = await curfewAhead();
      await saveCurfew({ visit: at }).expect(200);
      const g = await eventGuest(`curfew_start(now(), '${at}'::time) + interval '2 hours'`);
      const res = await api()
        .post(`${base()}/movements/offline`)
        .set(as('guardA'))
        .send({
          records: [
            {
              clientId: randomUUID(),
              kind: 'entry',
              occurredAt: new Date(Date.now() - 200).toISOString(),
              lotId: g.lotId,
              basis: 'event',
              eventGuestId: g.guestId,
              visitor: { fullName: 'Invitada Al Cumple', documentNumber: g.documentNumber },
            },
          ],
        });
      expect(res.status).toBe(201);
      expect(res.body.results[0]).toMatchObject({ status: 'recorded' });
      const [row] = await sql<{ curfew_at: Date; ends: Date }>(
        barrioA,
        'select m.curfew_at, e.ends_at as ends from movements m, events e where m.id = $1 and e.id = $2',
        [res.body.results[0].movementId, g.eventId],
      );
      expect(row.curfew_at.toISOString()).toBe(row.ends.toISOString());
    });

    test('una corrección conserva la hora del ingreso', async () => {
      await saveCurfew({ provider: '20:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      const entry = await enter({
        visitor: { fullName: 'Nombre Mal Escrito', documentNumber: dni() },
        lotId,
        category: 'provider',
        approval: { answeredByPersonId: ownerId },
      }).expect(201);
      const fixed = await api()
        .post(`${base()}/movements/${entry.body.id}/corrections`)
        .set(as('chiefA'))
        .send({ reason: 'Nombre mal escrito', changes: { fullName: 'Nombre Bien Escrito' } });
      expect(fixed.status).toBe(201);
      expect(fixed.body.curfewAt).toBe(entry.body.curfewAt);
    });
  });

  describe('en el puesto', () => {
    /**
     * Un ingreso cuyo toque de queda ya empezó. La API fija la hora al entrar, así que para no
     * depender de la hora a la que corre la prueba se copia un ingreso real con otra hora.
     */
    const pastCurfewEntry = async (fullName: string, minutesAgo: number) => {
      await saveCurfew({ provider: '20:00' }).expect(200);
      const { lotId, ownerId } = await freshLot();
      const real = await enter({
        visitor: { fullName: fullName + ' Real', documentNumber: dni() },
        lotId,
        category: 'provider',
        approval: { answeredByPersonId: ownerId },
      }).expect(201);
      await saveCurfew({}).expect(200);
      const [copy] = await sql(
        barrioA,
        `with fresh as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                                category, full_name, lot_id, basis, consultation_id, curfew_at)
         select fresh.id, fresh.id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                category, $2, lot_id, basis, consultation_id, now() - make_interval(mins => $3)
           from fresh, movements where movements.id = $1
         returning id`,
        [real.body.id, fullName, minutesAgo],
      );
      return copy.id;
    };

    test('quien pasó el toque de queda figura primero en Adentro ahora', async () => {
      const late = await pastCurfewEntry('Proveedor Pasado', 15);
      const list = await inside();
      const row = list.find((m) => m.entryId === late);
      expect(row).toMatchObject({ pastCurfew: true, minutesPastCurfew: 15 });
      const firstOnTime = list.findIndex((m) => !m.pastCurfew && !m.overdue);
      expect(list.findIndex((m) => m.entryId === late)).toBeLessThan(firstOnTime === -1 ? Infinity : firstOnTime);
    });

    test('al salir deja de figurar', async () => {
      const late = await pastCurfewEntry('Proveedor Que Sale', 5);
      await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ entryId: late }).expect(201);
      expect((await inside()).find((m) => m.entryId === late)).toBeUndefined();
    });
  });
});
