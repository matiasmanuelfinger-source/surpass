import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/** JPEG mínimo: alcanza con el encabezado y el cierre para que la API lo tome como foto. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

describe('consulta a la UF por el portal', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const persons: Record<string, string> = {};
  let lot10: string;
  let lot20: string;
  let lotB: string;
  let postA: string;
  let shiftA: string;
  const today = localToday();

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  /** DNI de 8 dígitos distinto en cada llamada. */
  const dni = () => String(52_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async (barrio: string, code = unique('L')) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const newPerson = async (barrio: string, fullName: string, userId: string | null = null) =>
    (await sql(barrio, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [barrio, fullName, userId]))[0]
      .id;
  const link = (barrio: string, lotId: string, personId: string, kind: string, validUntil: string | null = null) =>
    sql(barrio, 'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)', [
      barrio,
      lotId,
      personId,
      kind,
      validUntil,
    ]);
  /** Usuario con rol de vecino, su ficha en el padrón y su vínculo con la UF. */
  const resident = async (
    name: string,
    opts: { barrio?: string; lotId: string; kind: 'owner' | 'cohabitant' | 'tenant'; fullName: string; validUntil?: string },
  ) => {
    const barrio = opts.barrio ?? barrioA;
    users[name] = await createUser(db, { role: opts.kind, communityId: barrio });
    persons[name] = await newPerson(barrio, opts.fullName, users[name].id);
    await link(barrio, opts.lotId, persons[name], opts.kind, opts.validUntil ?? null);
    tokens[name] = await login(app, users[name]);
  };

  /** Datos de una visita distinta en cada llamada. */
  const visit = (extra: Body = {}): Body => ({
    visitor: { fullName: 'Visita ' + unique('v'), documentNumber: dni() },
    lotId: lot10,
    ...extra,
  });
  const ask = (who: string, body: Body = visit(), barrio = barrioA) =>
    api().post(`${base(barrio)}/consultation-requests`).set(as(who)).send(body);
  /** Consulta enviada por la guardia a la UF 10. Devuelve lo que respondió la API, más lo que se mandó. */
  const asked = async (body: Body = visit(), who = 'guardA') => {
    const res = await ask(who, body);
    expect(res.status).toBe(201);
    return { ...(res.body as Body & { id: string; fullName: string }), sent: body };
  };
  const statusOf = (who: string, id: string, barrio = barrioA) =>
    api().get(`${base(barrio)}/consultation-requests/${id}`).set(as(who));
  const cancel = (who: string, id: string) => api().post(`${base()}/consultation-requests/${id}/cancel`).set(as(who));
  const openList = (who: string) => api().get(`${base()}/consultation-requests`).set(as(who));
  const pending = (who: string, barrio = barrioA) => api().get(`${base(barrio)}/portal/consultation-requests`).set(as(who));
  const answer = (who: string, id: string, outcome: unknown = 'approved', barrio = barrioA) =>
    api().post(`${base(barrio)}/portal/consultation-requests/${id}/answer`).set(as(who)).send({ outcome });
  const photoFor = (who: string, id: string) =>
    api().get(`${base()}/portal/consultation-requests/${id}/photo`).set(as(who)).buffer(true);
  const enter = (who: string, body: Body) => api().post(`${base()}/movements/entries`).set(as(who)).send(body);
  /** Ingreso con la respuesta de una consulta, con los mismos datos con los que se consultó. */
  const enterWith = (req: { id: string; sent: Body }, extra: Body = {}, who = 'guardA') => {
    // La foto ya viajó con la consulta: el ingreso no la manda de nuevo.
    const { photo: _photo, ...sent } = req.sent;
    return enter(who, { ...sent, consultationRequestId: req.id, ...extra });
  };

  /** Pedido cargado directo en la base, para tiempos que la API no deja crear. */
  const stored = async (columns: Body = {}) => {
    const row: Body = {
      community_id: barrioA,
      lot_id: lot10,
      visitor_name: 'Visita ' + unique('s'),
      visitor_document: dni(),
      category: 'visit',
      shift_id: shiftA,
      guard_post_id: postA,
      guard_user_id: users.guardA.id,
      created_at: new Date(),
      call_after: new Date(Date.now() + 60_000),
      expires_at: new Date(Date.now() + 600_000),
      ...columns,
    };
    const names = Object.keys(row);
    const [{ id }] = await sql(
      barrioA,
      `insert into consultation_requests (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      names.map((n) => row[n]),
    );
    return {
      id,
      sent: { visitor: { fullName: row.visitor_name, documentNumber: row.visitor_document }, lotId: row.lot_id } as Body,
    };
  };
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  const auditOf = async (action: string, entityId: string) =>
    sql<{ actor_user_id: string | null; detail: Record<string, unknown> }>(
      barrioA,
      'select actor_user_id, detail from audit_log where action = $1 and entity_id = $2',
      [action, entityId],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Consultas' });
    barrioB = await createCommunity(db);
    lot10 = await newLot(barrioA, '10');
    lot20 = await newLot(barrioA, '20');
    lotB = await newLot(barrioB, '10');

    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardA2: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardIdle: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      strayOwner: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident('ownerA', { lotId: lot10, kind: 'owner', fullName: 'Olga Titular' });
    await resident('cohabA', { lotId: lot10, kind: 'cohabitant', fullName: 'Carlos Conviviente' });
    await resident('exTenant', { lotId: lot10, kind: 'tenant', fullName: 'Ema Exinquilina', validUntil: addDays(today, -10) });
    await resident('owner20', { lotId: lot20, kind: 'owner', fullName: 'Dora Dueña' });
    await resident('ownerB', { barrio: barrioB, lotId: lotB, kind: 'owner', fullName: 'Vecina de Otro Barrio' });

    const gateA = await createGate(db, barrioA, 'Acceso principal');
    const post = (name: string) =>
      sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [barrioA, gateA, name]);
    postA = (await post('Puesto 1'))[0].id;
    const post2 = (await post('Puesto 2'))[0].id;
    const post3 = (await post('Puesto 3'))[0].id;
    const gateB = await createGate(db, barrioB, 'Acceso B');
    const [postB] = await sql(barrioB, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioB,
      gateB,
      'Puesto B',
    ]);
    shiftA = (await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: postA }).expect(201)).body.id;
    await api().post(`${base()}/shifts`).set(as('guardA2')).send({ guardPostId: post2 }).expect(201);
    await api().post(`${base()}/shifts`).set(as('supervisorA')).send({ guardPostId: post3 }).expect(201);
    await api().post(`${base(barrioB)}/shifts`).set(as('guardB')).send({ guardPostId: postB.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('la guardia envía la consulta', () => {
    test('queda esperando respuesta y dice a quién se le avisó', async () => {
      const document = dni();
      const res = await ask('guardA', {
        visitor: { fullName: 'Pedro Sin Aviso', documentNumber: document },
        lotId: lot10,
        category: 'service',
        plate: 'ab 123 cd',
        companions: 1,
        notes: 'Viene a arreglar la pileta',
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        state: 'waiting',
        lotId: lot10,
        lotCode: '10',
        personId: null,
        fullName: 'Pedro Sin Aviso',
        documentNumber: document,
        category: 'service',
        plate: 'AB123CD',
        companions: 1,
        notes: 'Viene a arreglar la pileta',
        hasPhoto: false,
        createdAt: expect.any(String),
        secondsUntilCall: expect.any(Number),
        secondsUntilExpiry: expect.any(Number),
        answeredBy: null,
        approvalMinutes: 30,
        answeredAt: null,
        recipients: ['Carlos Conviviente', 'Olga Titular'],
        guardPostName: 'Puesto 1',
      });
      // De fábrica la guardia espera 60 segundos antes de llamar, y se puede responder por 10 minutos.
      expect(res.body.secondsUntilCall).toBeGreaterThan(55);
      expect(res.body.secondsUntilCall).toBeLessThanOrEqual(60);
      expect(res.body.secondsUntilExpiry).toBeGreaterThan(590);
      expect(res.body.secondsUntilExpiry).toBeLessThanOrEqual(600);
      expect(await auditOf('consultation_request.create', res.body.id)).toEqual([
        { actor_user_id: users.guardA.id, detail: { lotId: lot10, category: 'service' } },
      ]);
    });

    test('sin turno abierto no se consulta', async () => {
      const res = await ask('guardIdle');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('no_shift');
    });

    test.each(['ownerA', 'adminA', 'guardB'])('%s no puede enviar una consulta en el barrio A', async (who) => {
      expect((await ask(who)).status).toBe(403);
    });

    test('la UF de otro barrio no existe', async () => {
      expect((await ask('guardA', visit({ lotId: lotB }))).status).toBe(404);
    });

    test('la ficha de la UF le dice al guardia quién responde desde el portal', async () => {
      const withPortal = await api().get(`${base()}/guard/lots/${lot10}`).set(as('guardA')).expect(200);
      expect(withPortal.body.portalRecipients).toEqual(['Carlos Conviviente', 'Olga Titular']);

      const lonely = await newLot(barrioA);
      await link(barrioA, lonely, await newPerson(barrioA, 'Sin Cuenta'), 'owner');
      const without = await api().get(`${base()}/guard/lots/${lonely}`).set(as('guardA')).expect(200);
      expect(without.body.portalRecipients).toEqual([]);
    });

    test('si ningún residente vigente de la UF usa el portal, avisa que hay que llamar', async () => {
      const lotId = await newLot(barrioA);
      // Un residente sin cuenta, otro con la cuenta sin activar, otro con la cuenta dada de baja y un
      // inquilino con el alquiler vencido.
      await link(barrioA, lotId, await newPerson(barrioA, 'Sin Cuenta'), 'owner');
      const [inactive] = await db
        .query<{ id: string }>('insert into users (email, full_name) values ($1, $2) returning id', [`${unique('u')}@example.com`, 'Sin Activar'])
        .then((r) => r.rows);
      await db.query(`insert into role_assignments (user_id, role, scope, community_id) values ($1, 'cohabitant', 'community', $2)`, [
        inactive.id,
        barrioA,
      ]);
      await link(barrioA, lotId, await newPerson(barrioA, 'Sin Activar', inactive.id), 'cohabitant');
      const blocked = await createUser(db, { role: 'owner', communityId: barrioA, isActive: false });
      await link(barrioA, lotId, await newPerson(barrioA, 'Cuenta Dada de Baja', blocked.id), 'owner');
      const gone = await createUser(db, { role: 'tenant', communityId: barrioA });
      await link(barrioA, lotId, await newPerson(barrioA, 'Ya Se Fue', gone.id), 'tenant', addDays(today, -1));

      const res = await ask('guardA', visit({ lotId }));
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'no_portal',
        message: 'Ningún residente de esa UF usa el portal. Llamá por teléfono.',
      });
    });

    test('un rechazo vigente frena también una consulta nueva', async () => {
      const first = await asked();
      await answer('ownerA', first.id, 'rejected').expect(201);
      const again = await ask('guardA', first.sent);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('rejected');
    });

    test('la misma visita a la misma UF no genera dos consultas a la vez: devuelve la que está esperando', async () => {
      const first = await asked();
      const again = await ask('guardA2', first.sent);
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'already_waiting', requestId: first.id });
    });

    test.each([
      ['un tipo de ingreso que no se consulta', { category: 'resident' }],
      ['una foto que no es JPEG', { photo: photoOf(Buffer.from('<svg onload="alert(1)"/>')) }],
      ['una visita sin nombre', { visitor: { fullName: ' ' } }],
      ['un campo que no existe', { answeredBy: 'yo' }],
    ])('rechaza %s', async (_what, extra) => {
      expect((await ask('guardA', visit(extra))).status).toBe(400);
    });

    test('el barrio puede cambiar cuánto espera la guardia antes de llamar', async () => {
      const barrio = await createCommunity(db);
      await db.query(`update communities set settings = '{"consultationTimeoutSeconds": 20}' where id = $1`, [barrio]);
      const lotId = await newLot(barrio);
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      tokens.guardQuick = await login(app, guard);
      const owner = await createUser(db, { role: 'owner', communityId: barrio });
      await link(barrio, lotId, await newPerson(barrio, 'Rita Rápida', owner.id), 'owner');
      const gate = await createGate(db, barrio, 'Acceso');
      const [post] = await sql(barrio, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
        barrio,
        gate,
        'Puesto',
      ]);
      await api().post(`${base(barrio)}/shifts`).set(as('guardQuick')).send({ guardPostId: post.id }).expect(201);

      const res = await ask('guardQuick', visit({ lotId }), barrio);
      expect(res.status).toBe(201);
      expect(res.body.secondsUntilCall).toBeGreaterThan(15);
      expect(res.body.secondsUntilCall).toBeLessThanOrEqual(20);
    });
  });

  describe('el residente ve la consulta', () => {
    test('con nombre, motivo y puesto, pero sin el documento', async () => {
      const document = dni();
      const created = await asked(
        visit({
          visitor: { fullName: 'Lucía Llega', documentNumber: document },
          category: 'delivery',
          plate: 'AC456DE',
          companions: 2,
          notes: 'Trae un paquete',
          photo: photoOf(JPEG),
        }),
      );
      const res = await pending('ownerA').expect(200);
      const mine = res.body.find((r: Body) => r.id === created.id);
      expect(mine).toEqual({
        id: created.id,
        lotId: lot10,
        lotCode: '10',
        fullName: 'Lucía Llega',
        category: 'delivery',
        plate: 'AC456DE',
        companions: 2,
        notes: 'Trae un paquete',
        hasPhoto: true,
        createdAt: expect.any(String),
        secondsLeft: expect.any(Number),
        guardPostName: 'Puesto 1',
        gateName: 'Acceso principal',
      });
      expect(mine.secondsLeft).toBeGreaterThan(590);
      expect(JSON.stringify(res.body)).not.toContain(document);
    });

    test('la ven todos los residentes vigentes de la UF, y nadie más', async () => {
      const created = await asked();
      const seenBy = async (who: string) => (await pending(who).expect(200)).body.some((r: Body) => r.id === created.id);
      expect(await seenBy('ownerA')).toBe(true);
      expect(await seenBy('cohabA')).toBe(true);
      expect(await seenBy('owner20')).toBe(false);
      expect(await seenBy('exTenant')).toBe(false);
      expect(await seenBy('strayOwner')).toBe(false);
    });

    test.each(['guardA', 'adminA'])('%s no tiene consultas para responder', async (who) => {
      expect((await pending(who)).status).toBe(403);
    });

    test('una consulta respondida, cancelada o vencida deja de aparecer', async () => {
      const answered = await asked();
      await answer('cohabA', answered.id).expect(201);
      const cancelled = await asked();
      await cancel('guardA', cancelled.id).expect(201);
      const expired = await stored({ created_at: minutesAgo(11), call_after: minutesAgo(10), expires_at: minutesAgo(1) });
      const ids = (await pending('ownerA').expect(200)).body.map((r: Body) => r.id);
      expect(ids).not.toContain(answered.id);
      expect(ids).not.toContain(cancelled.id);
      expect(ids).not.toContain(expired.id);
    });

    test('la foto la ve solo un residente de la UF', async () => {
      const withPhoto = await asked(visit({ photo: photoOf(JPEG) }));
      const photo = await photoFor('cohabA', withPhoto.id);
      expect(photo.status).toBe(200);
      expect(photo.headers['content-type']).toBe('image/jpeg');
      expect(photo.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(photo.body, JPEG)).toBe(0);
      expect((await photoFor('owner20', withPhoto.id)).status).toBe(403);
      expect((await photoFor('guardA', withPhoto.id)).status).toBe(403);
      const without = await asked();
      expect((await photoFor('ownerA', without.id)).status).toBe(404);
    });
  });

  describe('el residente responde', () => {
    test('al aprobar, la guardia lo ve con quién respondió y queda asentado', async () => {
      const created = await asked();
      const res = await answer('ownerA', created.id, 'approved');
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: created.id, outcome: 'approved' });

      const seen = await statusOf('guardA', created.id).expect(200);
      expect(seen.body).toMatchObject({ state: 'approved', answeredBy: 'Olga Titular', answeredAt: expect.any(String) });
      const rows = await sql<Body>(
        barrioA,
        'select channel, outcome, answered_by_person_id, answered_by_name, visitor_name, shift_id from consultations where request_id = $1',
        [created.id],
      );
      expect(rows).toEqual([
        {
          channel: 'portal',
          outcome: 'approved',
          answered_by_person_id: persons.ownerA,
          answered_by_name: 'Olga Titular',
          visitor_name: created.fullName,
          shift_id: shiftA,
        },
      ]);
      expect(await auditOf('consultation_request.answer', created.id)).toEqual([
        { actor_user_id: users.ownerA.id, detail: { lotId: lot10, outcome: 'approved' } },
      ]);
    });

    test('vale la primera respuesta: la segunda se entera de quién respondió', async () => {
      const created = await asked();
      await answer('cohabA', created.id, 'rejected').expect(201);
      const late = await answer('ownerA', created.id, 'approved');
      expect(late.status).toBe(409);
      expect(late.body.message).toBe('Ya respondió Carlos Conviviente.');
      expect((await statusOf('guardA', created.id)).body).toMatchObject({ state: 'rejected', answeredBy: 'Carlos Conviviente' });
    });

    test('dos respuestas al mismo tiempo dejan una sola asentada', async () => {
      const created = await asked();
      const results = await Promise.all([answer('ownerA', created.id, 'approved'), answer('cohabA', created.id, 'rejected')]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const rows = await sql(barrioA, 'select id from consultations where request_id = $1', [created.id]);
      expect(rows).toHaveLength(1);
    });

    test.each([
      ['owner20', 'una residente de otra UF'],
      ['exTenant', 'una inquilina con el alquiler vencido'],
      ['strayOwner', 'una cuenta de vecino sin UF'],
    ])('%s (%s) no puede responder por la UF 10', async (who) => {
      const created = await asked();
      const res = await answer(who, created.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo responde un residente vigente de esa UF.');
    });

    test.each(['guardA', 'adminA'])('%s no responde consultas', async (who) => {
      const created = await asked();
      expect((await answer(who, created.id)).status).toBe(403);
    });

    test('desde otro barrio la consulta no existe', async () => {
      const created = await asked();
      expect((await answer('ownerB', created.id, 'approved', barrioB)).status).toBe(404);
    });

    test('una consulta que la guardia retiró ya no se responde', async () => {
      const created = await asked();
      await cancel('guardA', created.id).expect(201);
      const res = await answer('ownerA', created.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('La guardia retiró esta consulta.');
    });

    test('una consulta vencida ya no se responde', async () => {
      const old = await stored({ created_at: minutesAgo(11), call_after: minutesAgo(10), expires_at: minutesAgo(1) });
      const res = await answer('ownerA', old.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esta consulta ya venció.');
      expect((await statusOf('guardA', old.id)).body.state).toBe('expired');
    });

    test('pasado el tiempo de espera de la guardia todavía se puede responder', async () => {
      const slow = await stored({ created_at: minutesAgo(3), call_after: minutesAgo(2) });
      expect((await statusOf('guardA', slow.id)).body).toMatchObject({ state: 'waiting', secondsUntilCall: 0 });
      await answer('ownerA', slow.id).expect(201);
    });

    test.each([['maybe'], [null], [true]])('rechaza la respuesta %p', async (outcome) => {
      const created = await asked();
      expect((await answer('ownerA', created.id, outcome)).status).toBe(400);
    });
  });

  describe('el ingreso con la respuesta de la UF', () => {
    test('con la aprobación entra sin llamar, con la foto de la consulta y el tipo consultado', async () => {
      const created = await asked(visit({ category: 'delivery', photo: photoOf(JPEG) }));
      await answer('ownerA', created.id).expect(201);
      // Aunque el ingreso diga otro tipo, vale el que vio el residente al aprobar.
      const res = await enterWith(created, { category: 'visit' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        direction: 'entry',
        basis: 'consultation',
        approvedBy: 'Olga Titular',
        approvalChannel: 'portal',
        category: 'delivery',
        maxStayMinutes: 60,
        hasPhoto: true,
        lotId: lot10,
      });
      const photo = await api().get(`${base()}/movements/${res.body.id}/photo`).set(as('guardA')).buffer(true);
      expect(Buffer.compare(photo.body, JPEG)).toBe(0);
      expect((await statusOf('guardA', created.id)).body.state).toBe('used');
    });

    test('una aprobación sirve para un solo ingreso', async () => {
      const created = await asked();
      await answer('ownerA', created.id).expect(201);
      await enterWith(created).expect(201);
      const again = await enterWith(created, { confirmAlreadyInside: true });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'request_used', message: 'Esa aprobación ya se usó para un ingreso.' });
    });

    test('dos puestos que registran la misma aprobación a la vez dejan un solo ingreso', async () => {
      const created = await asked();
      await answer('ownerA', created.id).expect(201);
      const results = await Promise.all([
        enterWith(created, { confirmAlreadyInside: true }, 'guardA'),
        enterWith(created, { confirmAlreadyInside: true }, 'guardA2'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    test('mientras la UF no responde, no hay ingreso', async () => {
      const created = await asked();
      const res = await enterWith(created);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'needs_approval', message: 'La UF todavía no respondió la consulta.' });
    });

    test('un rechazo por el portal frena el ingreso y aparece entre los rechazos del turno', async () => {
      const created = await asked();
      await answer('cohabA', created.id, 'rejected').expect(201);
      const withRequest = await enterWith(created);
      expect(withRequest.status).toBe(409);
      expect(withRequest.body.code).toBe('rejected');
      // Tampoco entra diciendo que otro residente aprobó por teléfono.
      const byPhone = await enter('guardA', { ...created.sent, approval: { answeredByPersonId: persons.ownerA } });
      expect(byPhone.status).toBe(409);
      expect(byPhone.body.code).toBe('rejected');

      const list = await api().get(`${base()}/movements`).set(as('guardA')).expect(200);
      const rejection = list.body.rejections.find((r: Body) => r.visitorName === created.fullName);
      expect(rejection).toMatchObject({ answeredBy: 'Carlos Conviviente', channel: 'portal', lotCode: '10' });
    });

    test('un supervisor pasa por alto un rechazo hecho por el portal, con motivo escrito', async () => {
      const created = await asked();
      await answer('ownerA', created.id, 'rejected').expect(201);
      const res = await enter('supervisorA', { ...created.sent, override: { reason: 'El titular llamó para corregir' } });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ basis: 'override', overrideReason: 'El titular llamó para corregir' });
    });

    test('la aprobación vale solo para la visita y la UF por los que se consultó', async () => {
      const created = await asked();
      await answer('ownerA', created.id).expect(201);
      const otherPerson = await enter('guardA', { ...visit(), consultationRequestId: created.id });
      expect(otherPerson.status).toBe(400);
      expect(otherPerson.body.message).toBe('Esa consulta fue por otra persona.');
      const otherLot = await enterWith(created, { lotId: lot20 });
      expect(otherLot.status).toBe(400);
      expect(otherLot.body.message).toBe('Esa consulta fue por otra UF.');
    });

    test('una aprobación de hace más de 30 minutos ya no sirve', async () => {
      const old = await stored({ created_at: minutesAgo(45), call_after: minutesAgo(44), expires_at: minutesAgo(35) });
      await sql(
        barrioA,
        `insert into consultations (community_id, lot_id, visitor_name, visitor_document, channel, outcome, answered_by_person_id,
                                    answered_by_name, shift_id, guard_user_id, request_id, created_at)
         select community_id, lot_id, visitor_name, visitor_document, 'portal', 'approved', $2, 'Olga Titular', shift_id,
                guard_user_id, id, $3 from consultation_requests where id = $1`,
        [old.id, persons.ownerA, minutesAgo(40)],
      );
      expect((await statusOf('guardA', old.id)).body.state).toBe('expired');
      const res = await enterWith(old);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'request_expired', message: 'Esa aprobación venció. Volvé a consultar a la UF.' });
    });

    test('una consulta de otro barrio no existe', async () => {
      const res = await enter('guardA', { ...visit(), consultationRequestId: '6f0e0f4e-0000-4000-8000-000000000000' });
      expect(res.status).toBe(404);
    });

    test('el residente ve en los movimientos de su UF quién aprobó y por dónde', async () => {
      const created = await asked();
      await answer('cohabA', created.id).expect(201);
      const entry = await enterWith(created).expect(201);
      const history = await api().get(`${base()}/lots/${lot10}/movements`).set(as('ownerA')).expect(200);
      const mine = history.body.find((m: Body) => m.id === entry.body.id);
      expect(mine).toMatchObject({ basis: 'consultation', authorizedBy: 'Carlos Conviviente', approvalChannel: 'portal' });
    });
  });

  describe('la guardia retira la consulta', () => {
    test('queda cancelada y auditada, y después puede asentar la respuesta por teléfono', async () => {
      const created = await asked();
      const res = await cancel('guardA', created.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: created.id, state: 'cancelled' });
      expect(await auditOf('consultation_request.cancel', created.id)).toEqual([{ actor_user_id: users.guardA.id, detail: {} }]);

      const byPhone = await enter('guardA', { ...created.sent, approval: { answeredByPersonId: persons.ownerA } });
      expect(byPhone.status).toBe(201);
      expect(byPhone.body).toMatchObject({ basis: 'consultation', approvedBy: 'Olga Titular', approvalChannel: 'phone' });
    });

    test('la retira también otro guardia del barrio', async () => {
      const created = await asked();
      expect((await cancel('guardA2', created.id)).status).toBe(201);
    });

    test('no se retira dos veces', async () => {
      const created = await asked();
      await cancel('guardA', created.id).expect(201);
      const again = await cancel('guardA', created.id);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa consulta ya estaba retirada.');
    });

    test('si la UF ya respondió, no se retira: la guardia se entera de la respuesta', async () => {
      const created = await asked();
      await answer('ownerA', created.id, 'approved').expect(201);
      const res = await cancel('guardA', created.id);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'already_answered', state: 'approved', message: 'Ya respondió Olga Titular.' });
    });

    test.each(['ownerA', 'adminA', 'guardB'])('%s no puede retirar una consulta del barrio A', async (who) => {
      const created = await asked();
      expect((await cancel(who, created.id)).status).toBe(403);
    });
  });

  describe('consultas en curso para el puesto', () => {
    /** Respuesta por el portal cargada directo en la base, para ponerle una hora pasada. */
    const answeredAt = (requestId: string, outcome: 'approved' | 'rejected', at: Date) =>
      sql(
        barrioA,
        `insert into consultations (community_id, lot_id, visitor_name, visitor_document, channel, outcome, answered_by_person_id,
                                    answered_by_name, shift_id, guard_user_id, request_id, created_at)
         select community_id, lot_id, visitor_name, visitor_document, 'portal', $4, $2, 'Olga Titular', shift_id,
                guard_user_id, id, $3 from consultation_requests where id = $1`,
        [requestId, persons.ownerA, at, outcome],
      );

    test('lista las que esperan respuesta y las aprobadas sin usar, de todos los puestos', async () => {
      const waiting = await asked();
      const approved = await asked();
      await answer('ownerA', approved.id).expect(201);
      const used = await asked();
      await answer('ownerA', used.id).expect(201);
      await enterWith(used).expect(201);
      const cancelled = await asked();
      await cancel('guardA', cancelled.id).expect(201);
      const expired = await stored({ created_at: minutesAgo(11), call_after: minutesAgo(10), expires_at: minutesAgo(1) });

      const res = await openList('guardA2').expect(200);
      const states = new Map(res.body.map((r: Body) => [r.id, r.state]));
      expect(states.get(waiting.id)).toBe('waiting');
      expect(states.get(approved.id)).toBe('approved');
      for (const gone of [used, cancelled, expired]) expect(states.has(gone.id)).toBe(false);
    });

    test('un rechazo queda a la vista 10 minutos, para que el guardia que atendió a otro se entere', async () => {
      const rejected = await asked();
      await answer('ownerA', rejected.id, 'rejected').expect(201);
      const recent = await stored({ created_at: minutesAgo(12), call_after: minutesAgo(11), expires_at: minutesAgo(2) });
      await answeredAt(recent.id, 'rejected', minutesAgo(9));
      const old = await stored({ created_at: minutesAgo(14), call_after: minutesAgo(13), expires_at: minutesAgo(4) });
      await answeredAt(old.id, 'rejected', minutesAgo(11));

      const res = await openList('guardA2').expect(200);
      const byId = new Map<string, Body>(res.body.map((r: Body) => [r.id, r]));
      expect(byId.get(rejected.id)).toMatchObject({ state: 'rejected', answeredBy: 'Olga Titular' });
      expect(byId.get(recent.id)).toMatchObject({ state: 'rejected' });
      expect(byId.has(old.id)).toBe(false);
    });

    test('un rechazo que el supervisor pasó por alto deja de figurar: esa visita ya entró', async () => {
      const created = await asked();
      await answer('ownerA', created.id, 'rejected').expect(201);
      const listed = async () => (await openList('guardA').expect(200)).body.some((r: Body) => r.id === created.id);
      expect(await listed()).toBe(true);
      await enter('supervisorA', { ...created.sent, override: { reason: 'El titular llamó para corregir' } }).expect(201);
      expect(await listed()).toBe(false);
    });

    test.each(['ownerA', 'adminA', 'guardB'])('%s no ve las consultas en curso del barrio A', async (who) => {
      expect((await openList(who)).status).toBe(403);
    });

    test('desde otro barrio una consulta no existe', async () => {
      const created = await asked();
      expect((await statusOf('guardB', created.id, barrioB)).status).toBe(404);
      expect((await statusOf('ownerA', created.id)).status).toBe(403);
    });
  });
});
