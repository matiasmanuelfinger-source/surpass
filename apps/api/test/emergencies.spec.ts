import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, ownerPool } from './helpers';

/**
 * Botón de emergencias: un residente avisa desde el portal, la guardia lo ve en el puesto, alguien
 * la toma ("voy en camino") y la cierra con lo que pasó. Nada se edita ni se borra; el estado sale
 * de quién la tomó y de cómo se cerró.
 */
describe('emergencias', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let ufAlquilada: string;
  let postId: string;
  let post2Id: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  type Body = Record<string, unknown>;
  type View = Body & { id: string; state: string };
  const raise = (who: string, body: Body, barrio = barrioA) =>
    api().post(`${base(barrio)}/emergencies`).set(as(who)).send(body);
  const raised = async (who: string, lotId: string, kind = 'medical', note?: string) => {
    const res = await raise(who, { lotId, kind, note });
    expect(res.status).toBe(201);
    return res.body as View;
  };
  const guardList = async (who = 'guardA') =>
    (await api().get(`${base()}/guard/emergencies`).set(as(who)).expect(200)).body as View[];
  const mine = async (who: string) => (await api().get(`${base()}/emergencies/mine`).set(as(who)).expect(200)).body as View[];
  const acknowledge = (who: string, id: string) =>
    api().post(`${base()}/guard/emergencies/${id}/acknowledge`).set(as(who)).send({});
  const close = (who: string, id: string, body: Body = { outcome: 'attended', notes: 'Llegó la ambulancia y la trasladó' }) =>
    api().post(`${base()}/guard/emergencies/${id}/close`).set(as(who)).send(body);
  const cancel = (who: string, id: string) => api().post(`${base()}/emergencies/${id}/cancel`).set(as(who)).send({});
  const closeAll = async () => {
    for (const e of await guardList()) {
      if (e.state === 'open') await acknowledge('guardA', e.id).expect(201);
      await close('guardA', e.id).expect(201);
    }
  };
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const resident = async (userId: string | null, fullName: string, lotId: string, kind: string, phone: string | null = null) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id, phone) values ($1, $2, $3, $4) returning id',
      [barrioA, fullName, userId, phone],
    );
    await sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      lotId,
      person.id,
      kind,
    ]);
    return person.id;
  };
  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Emergencias' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guard2A: await createUser(db, { role: 'guard', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      cohabA: await createUser(db, { role: 'cohabitant', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      landlord: await createUser(db, { role: 'owner', communityId: barrioA }),
      tenant: await createUser(db, { role: 'tenant', communityId: barrioA }),
      ownerB: await createUser(db, { role: 'owner', communityId: barrioB }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.ownerA.id, 'Olga Titular', uf10, 'owner', '11 5555-1010');
    await resident(users.cohabA.id, 'Coni Conviviente', uf10, 'cohabitant');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
    await resident(users.landlord.id, 'Lola Locadora', ufAlquilada, 'owner');
    await resident(users.tenant.id, 'Tito Inquilino', ufAlquilada, 'tenant');
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [{ id: postId }] = await sql(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Puesto 1'],
    );
    [{ id: post2Id }] = await sql(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Puesto 2'],
    );
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: postId }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el residente avisa', () => {
    afterEach(closeAll);

    test('un residente de la UF avisa una emergencia médica y queda auditada', async () => {
      const emergency = await raised('ownerA', uf10, 'medical', '  Mi papá se descompuso  ');
      expect(emergency).toMatchObject({
        lotId: uf10,
        lotCode: '10',
        kind: 'medical',
        note: 'Mi papá se descompuso',
        raisedByName: 'Olga Titular',
        raisedByPhone: '11 5555-1010',
        state: 'open',
        attendedByName: null,
        closedAt: null,
        repeated: false,
      });
      expect((await auditOf('emergency.raise')).at(-1)).toMatchObject({
        actor_user_id: users.ownerA.id,
        detail: { emergencyId: emergency.id, lotId: uf10, kind: 'medical' },
      });
    });

    test('apretar de nuevo mientras sigue abierta no crea otra: devuelve la misma', async () => {
      const first = await raised('ownerA', uf10, 'security');
      const again = await raise('cohabA', { lotId: uf10, kind: 'fire' });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ id: first.id, kind: 'security', repeated: true });
      expect((await guardList()).filter((e) => e.lotId === uf10)).toHaveLength(1);
    });

    test('varias a la vez tampoco crean más de una', async () => {
      const presses = await Promise.all(
        Array.from({ length: 8 }, (_, i) => raise(i % 2 ? 'ownerA' : 'cohabA', { lotId: uf10, kind: 'medical' })),
      );
      expect(presses.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201]);
      expect(new Set(presses.map((r) => r.body.id)).size).toBe(1);
    });

    test('un aviso que llega mientras se guarda otro de la misma UF espera y devuelve ese', async () => {
      const [person] = await sql(barrioA, 'select id from persons where user_id = $1', [users.ownerA.id]);
      let press: Promise<request.Response> | undefined;
      const inFlight = await db.withCommunity(barrioA, async (tx) => {
        // Lo mismo que hace la API al guardar un aviso, sin terminar todavía la transacción.
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`emergency:${uf10}`]);
        const { rows } = await tx.query<{ id: string }>(
          `insert into emergencies (community_id, lot_id, kind, raised_by, raised_by_person_id, raised_by_name)
           values ($1, $2, 'medical', $3, $4, 'Olga Titular') returning id`,
          [barrioA, uf10, users.ownerA.id, person.id],
        );
        press = raise('cohabA', { lotId: uf10, kind: 'fire' }).then((r) => r);
        await new Promise((resolve) => setTimeout(resolve, 300));
        return rows[0].id;
      });
      const res = await press!;
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: inFlight, repeated: true });
    });

    test('una vez cerrada, un aviso nuevo es otra emergencia', async () => {
      const first = await raised('ownerA', uf10);
      await acknowledge('guardA', first.id).expect(201);
      await close('guardA', first.id).expect(201);
      const second = await raised('ownerA', uf10);
      expect(second.id).not.toBe(first.id);
    });

    test('cada UF tiene la suya', async () => {
      const a = await raised('ownerA', uf10);
      const b = await raised('owner11', uf11);
      expect(a.id).not.toBe(b.id);
    });

    test('solo para una UF donde es residente vigente', async () => {
      const res = await raise('ownerA', { lotId: uf11, kind: 'medical' });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo avisa un residente vigente de esa UF.');
    });

    test('el propietario de una UF alquilada no avisa por ella; el inquilino sí', async () => {
      await raise('landlord', { lotId: ufAlquilada, kind: 'medical' }).expect(403);
      expect((await raised('tenant', ufAlquilada)).raisedByName).toBe('Tito Inquilino');
    });

    test('pide un tipo conocido y una UF del barrio', async () => {
      await raise('ownerA', { lotId: uf10, kind: 'terremoto' }).expect(400);
      await raise('ownerA', { lotId: uf10, kind: 'medical', note: 'x'.repeat(301) }).expect(400);
      await raise('ownerA', { lotId: 'no-es-uuid', kind: 'medical' }).expect(400);
      const lotB = await newLot('10', barrioB);
      await raise('ownerA', { lotId: lotB, kind: 'medical' }).expect(403);
    });

    test('la guardia y la administración no avisan desde el portal', async () => {
      for (const who of ['guardA', 'adminA', 'chiefA', 'staffA']) {
        await raise(who, { lotId: uf10, kind: 'medical' }).expect(403);
      }
      await raise('ownerB', { lotId: uf10, kind: 'medical' }).expect(403);
    });
  });

  describe('la guardia atiende', () => {
    afterEach(closeAll);

    test('el puesto ve las emergencias abiertas, la primera arriba', async () => {
      const first = await raised('ownerA', uf10, 'fire');
      const second = await raised('owner11', uf11, 'security');
      const list = await guardList();
      expect(list.map((e) => e.id)).toEqual([first.id, second.id]);
      expect(list[0]).toMatchObject({ lotCode: '10', kind: 'fire', state: 'open', raisedByName: 'Olga Titular' });
      expect((await guardList('supervisorA')).length).toBe(2);
      expect((await guardList('chiefA')).length).toBe(2);
    });

    test('un guardia la toma: queda a su nombre y el residente lo ve', async () => {
      const emergency = await raised('ownerA', uf10);
      const res = await acknowledge('guardA', emergency.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'attending', attendedByName: 'Usuario de Prueba' });
      expect((await mine('cohabA')).find((e) => e.id === emergency.id)).toMatchObject({ state: 'attending' });
      expect((await auditOf('emergency.acknowledge')).at(-1)).toMatchObject({
        actor_user_id: users.guardA.id,
        detail: { emergencyId: emergency.id },
      });
    });

    test('para tomarla hace falta estar de turno', async () => {
      const emergency = await raised('ownerA', uf10);
      const res = await acknowledge('guard2A', emergency.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Primero tomá un puesto para empezar tu turno.');
    });

    test('la toma uno solo: el segundo se entera de quién la tiene', async () => {
      const emergency = await raised('ownerA', uf10);
      await api().post(`${base()}/shifts`).set(as('supervisorA')).send({ guardPostId: post2Id }).expect(201);
      const [a, b] = await Promise.all([acknowledge('guardA', emergency.id), acknowledge('supervisorA', emergency.id)]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body.message).toBe('Ya la está atendiendo Usuario de Prueba.');
    });

    test('se cierra con lo que pasó y deja de figurar en el puesto', async () => {
      const emergency = await raised('ownerA', uf10);
      await acknowledge('guardA', emergency.id).expect(201);
      const res = await close('guardA', emergency.id, { outcome: 'false_alarm', notes: '  Se activó sin querer  ' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'closed', outcome: 'false_alarm', closingNotes: 'Se activó sin querer' });
      expect((await guardList()).find((e) => e.id === emergency.id)).toBeUndefined();
      expect((await mine('ownerA')).find((e) => e.id === emergency.id)).toMatchObject({ state: 'closed' });
      expect((await auditOf('emergency.close')).at(-1)).toMatchObject({
        detail: { emergencyId: emergency.id, outcome: 'false_alarm' },
      });
    });

    test('cerrarla pide qué pasó, y antes hay que tomarla', async () => {
      const emergency = await raised('ownerA', uf10);
      const early = await close('guardA', emergency.id);
      expect(early.status).toBe(409);
      expect(early.body.message).toBe('Primero tomala: así el vecino sabe que alguien va.');
      await acknowledge('guardA', emergency.id).expect(201);
      await close('guardA', emergency.id, { outcome: 'attended', notes: '  ' }).expect(400);
      await close('guardA', emergency.id, { outcome: 'cancelled', notes: 'x' }).expect(400);
    });

    test('una emergencia cerrada no se vuelve a cerrar ni a tomar', async () => {
      const emergency = await raised('ownerA', uf10);
      await acknowledge('guardA', emergency.id).expect(201);
      await close('guardA', emergency.id).expect(201);
      expect((await close('guardA', emergency.id)).body.message).toBe('Esta emergencia ya está cerrada.');
      await acknowledge('guardA', emergency.id).expect(409);
    });

    test('el residente y la administración no la toman ni la cierran', async () => {
      const emergency = await raised('ownerA', uf10);
      for (const who of ['ownerA', 'adminA', 'staffA']) {
        await acknowledge(who, emergency.id).expect(403);
        await close(who, emergency.id).expect(403);
        await api().get(`${base()}/guard/emergencies`).set(as(who)).expect(403);
      }
    });

    test('la guardia de otro barrio no la ve ni la toca', async () => {
      const emergency = await raised('ownerA', uf10);
      await api().get(`${base()}/guard/emergencies`).set(as('guardB')).expect(403);
      await api().post(`${base(barrioB)}/guard/emergencies/${emergency.id}/acknowledge`).set(as('guardB')).send({}).expect(404);
      expect(await api().get(`${base(barrioB)}/guard/emergencies`).set(as('guardB')).expect(200)).toMatchObject({ body: [] });
    });
  });

  describe('el residente cancela', () => {
    afterEach(closeAll);

    test('si fue sin querer, la cancela y la guardia deja de verla', async () => {
      const emergency = await raised('ownerA', uf10);
      const res = await cancel('cohabA', emergency.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'closed', outcome: 'cancelled', closedByName: 'Coni Conviviente' });
      expect((await guardList()).find((e) => e.id === emergency.id)).toBeUndefined();
      expect((await auditOf('emergency.cancel')).at(-1)).toMatchObject({ actor_user_id: users.cohabA.id });
    });

    test('también si la guardia ya la tomó, y el que la tomó lo ve en el historial', async () => {
      const emergency = await raised('ownerA', uf10);
      await acknowledge('guardA', emergency.id).expect(201);
      await cancel('ownerA', emergency.id).expect(201);
      const history = (await api().get(`${base()}/emergencies`).set(as('chiefA')).expect(200)).body as View[];
      expect(history.find((e) => e.id === emergency.id)).toMatchObject({ outcome: 'cancelled', attendedByName: 'Usuario de Prueba' });
    });

    test('solo la cancela un residente de esa UF, y una sola vez', async () => {
      const emergency = await raised('ownerA', uf10);
      expect((await cancel('owner11', emergency.id)).status).toBe(403);
      await cancel('guardA', emergency.id).expect(403);
      await cancel('ownerA', emergency.id).expect(201);
      expect((await cancel('ownerA', emergency.id)).body.message).toBe('Esta emergencia ya está cerrada.');
    });

    test('cada residente ve solo las de sus UF', async () => {
      const own = await raised('ownerA', uf10);
      const other = await raised('owner11', uf11);
      const ids = (await mine('cohabA')).map((e) => e.id);
      expect(ids).toContain(own.id);
      expect(ids).not.toContain(other.id);
      await api().get(`${base()}/emergencies/mine`).set(as('guardA')).expect(403);
    });

    test('las cerradas de hace más de una semana ya no se le muestran', async () => {
      const [person] = await sql(barrioA, 'select id from persons where user_id = $1', [users.owner11.id]);
      const [old] = await sql(
        barrioA,
        `insert into emergencies (community_id, lot_id, kind, raised_by, raised_by_person_id, raised_by_name, created_at)
         values ($1, $2, 'other', $3, $4, 'Omar Once', now() - interval '8 days') returning id`,
        [barrioA, uf11, users.owner11.id, person.id],
      );
      expect((await mine('owner11')).map((e) => e.id)).toContain(old.id);
      await cancel('owner11', old.id).expect(201);
      expect((await mine('owner11')).map((e) => e.id)).not.toContain(old.id);
    });
  });

  describe('historial', () => {
    test('la administración y el jefe de seguridad ven todas; el guardia y el residente no', async () => {
      const emergency = await raised('ownerA', uf10);
      await acknowledge('guardA', emergency.id).expect(201);
      await close('guardA', emergency.id).expect(201);
      for (const who of ['adminA', 'chiefA']) {
        const history = (await api().get(`${base()}/emergencies`).set(as(who)).expect(200)).body as View[];
        expect(history[0]).toMatchObject({ id: emergency.id, state: 'closed', outcome: 'attended', closedByName: 'Usuario de Prueba' });
      }
      for (const who of ['guardA', 'ownerA', 'staffA']) await api().get(`${base()}/emergencies`).set(as(who)).expect(403);
    });

    test('una emergencia, su atención y su cierre no se modifican ni se borran', async () => {
      const pool = ownerPool();
      try {
        for (const table of ['emergencies', 'emergency_acknowledgements', 'emergency_closures']) {
          const client = await pool.connect();
          try {
            await client.query('begin');
            await client.query("select set_config('app.community_id', $1, true)", [barrioA]);
            await expect(client.query(`update ${table} set community_id = community_id`)).rejects.toThrow(/solo agregado/);
          } finally {
            await client.query('rollback');
            client.release();
          }
        }
      } finally {
        await pool.end();
      }
      const remove = ['delete', 'from emergencies'].join(' ');
      await expect(sql(barrioA, remove)).rejects.toThrow();
    });
  });
});
