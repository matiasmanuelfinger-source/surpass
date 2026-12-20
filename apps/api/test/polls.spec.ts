import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Encuestas y votaciones: la administración publica una pregunta con sus opciones y una fecha de
 * cierre. En una encuesta vota cada residente; en una votación, una vez por UF. El voto es secreto
 * y no se cambia. Los vecinos ven el resultado al cerrar; la administración lo ve mientras tanto.
 */
describe('encuestas y votaciones', () => {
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
  type Option = { id: string; label: string };
  type Poll = Body & {
    id: string;
    status: string;
    options: Option[];
    results: { optionId: string; label: string; votes: number }[] | null;
  };
  const post = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/${path}`)
      .set(as(who))
      .send(body);
  const get = (who: string, path: string, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/${path}`)
      .set(as(who));
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const POOL = {
    title: '¿Techamos la pileta?',
    description: 'Presupuesto adjunto en la administración.',
    kind: 'per_unit',
    options: ['Sí', 'No', 'Me abstengo'],
  };
  const publish = async (body: Body = {}) => {
    const res = await post('adminA', 'polls', { ...POOL, closesAt: inDays(7), ...body });
    expect(res.status).toBe(201);
    return res.body as Poll;
  };
  const vote = (who: string, poll: Poll, option: number, lotId?: string) =>
    post(who, `polls/${poll.id}/votes`, { optionId: poll.options[option].id, ...(lotId ? { lotId } : {}) });
  const listFor = async (who: string) => (await get(who, 'polls').expect(200)).body as Poll[];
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
    barrioA = await createCommunity(db, { name: 'Barrio de la Asamblea' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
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

  describe('publicar', () => {
    test('la administración publica una votación por UF y queda auditada', async () => {
      const closesAt = inDays(7);
      const res = await post('adminA', 'polls', { ...POOL, title: '  ¿Techamos la pileta? ', closesAt });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        title: '¿Techamos la pileta?',
        description: 'Presupuesto adjunto en la administración.',
        kind: 'per_unit',
        closesAt,
        status: 'open',
        createdByName: 'Usuario de Prueba',
        votes: 0,
      });
      expect(res.body.options.map((o: Option) => o.label)).toEqual(['Sí', 'No', 'Me abstengo']);
      expect(res.body.results.map((r: { votes: number }) => r.votes)).toEqual([0, 0, 0]);
      const audit = (await auditOf('poll.create')).find((a) => a.detail.pollId === res.body.id);
      expect(audit).toMatchObject({ actor_user_id: users.adminA.id, detail: { kind: 'per_unit' } });
    });

    test.each([
      [{ options: ['Sí'] }, 'Poné al menos dos opciones.'],
      [{ options: ['Sí', ' sí '] }, 'Hay opciones repetidas.'],
      [{ options: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] }, null],
      [{ options: ['Sí', '  '] }, null],
      [{ closesAt: new Date(Date.now() - 60_000).toISOString() }, 'El cierre tiene que ser más adelante.'],
      [{ closesAt: inDays(91) }, 'La votación puede durar hasta 90 días.'],
      [{ title: ' ' }, 'Escribí la pregunta.'],
      [{ kind: 'por_mayoria' }, null],
    ])('rechaza una votación mal armada: %j', async (change, message) => {
      const res = await post('adminA', 'polls', { ...POOL, closesAt: inDays(7), ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('publica también el personal; el jefe, la guardia y los vecinos no', async () => {
      const res = await post('staffA', 'polls', { ...POOL, closesAt: inDays(3) });
      expect(res.status).toBe(201);
      for (const who of ['chiefA', 'guardA', 'ownerA']) {
        await post(who, 'polls', { ...POOL, closesAt: inDays(3) }).expect(403);
      }
    });
  });

  describe('votar', () => {
    test('en una votación por UF vota un residente por su UF, una sola vez, y el voto es secreto', async () => {
      const poll = await publish();
      const res = await vote('cohabA', poll, 0, uf10);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: poll.id });
      const again = await vote('ownerA', poll, 1, uf10);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Tu UF ya votó.');
      await vote('owner11', poll, 1, uf11).expect(201);
      const audit = (await auditOf('poll.vote')).filter((a) => a.detail.pollId === poll.id);
      expect(audit).toHaveLength(2);
      expect(audit[0]).toMatchObject({ actor_user_id: users.cohabA.id, detail: { pollId: poll.id, lotId: uf10 } });
      expect(JSON.stringify(audit)).not.toContain(poll.options[0].id);
    });

    test('vota por la UF solo quien vive en ella: en una UF alquilada, el inquilino', async () => {
      const poll = await publish();
      const other = await vote('ownerA', poll, 0, uf11);
      expect(other.status).toBe(403);
      expect(other.body.message).toBe('Solo vota un residente vigente de esa UF.');
      await vote('landlord', poll, 0, ufAlquilada).expect(403);
      await vote('tenant', poll, 0, ufAlquilada).expect(201);
      await vote('ownerA', poll, 0).expect(400);
    });

    test('en una encuesta vota cada residente una vez', async () => {
      const poll = await publish({ kind: 'per_person' });
      await vote('ownerA', poll, 0).expect(201);
      await vote('cohabA', poll, 1).expect(201);
      const again = await vote('ownerA', poll, 1);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ya votaste.');
      // Quien alquila su UF no figura como residente mientras dura el contrato.
      await vote('landlord', poll, 0).expect(403);
    });

    test('la opción tiene que ser de esa votación', async () => {
      const poll = await publish();
      const other = await publish();
      const res = await post('ownerA', `polls/${poll.id}/votes`, { optionId: other.options[0].id, lotId: uf10 });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Esa opción no es de esta votación.');
      await post('ownerA', `polls/${randomUUID()}/votes`, { optionId: other.options[0].id, lotId: uf10 }).expect(404);
    });

    test('la guardia y la administración no votan', async () => {
      const poll = await publish({ kind: 'per_person' });
      for (const who of ['guardA', 'adminA']) await vote(who, poll, 0).expect(403);
    });
  });

  describe('cierre y resultados', () => {
    test('el vecino ve el resultado recién al cerrar; la administración, mientras tanto', async () => {
      const poll = await publish();
      await vote('ownerA', poll, 0, uf10).expect(201);
      await vote('tenant', poll, 0, ufAlquilada).expect(201);
      await vote('owner11', poll, 1, uf11).expect(201);

      const forAdmin = (await listFor('adminA')).find((p) => p.id === poll.id) as Poll;
      expect(forAdmin.results?.map((r) => r.votes)).toEqual([2, 1, 0]);
      expect(forAdmin.votes).toBe(3);

      const forOwner = (await listFor('cohabA')).find((p) => p.id === poll.id) as Poll;
      expect(forOwner).toMatchObject({ status: 'open', results: null, votes: null });
      expect(forOwner.myLots).toEqual([{ lotId: uf10, code: '10', voted: true }]);

      const closed = await post('adminA', `polls/${poll.id}/close`);
      expect(closed.status).toBe(201);
      expect(closed.body).toMatchObject({ status: 'closed', closedByName: 'Usuario de Prueba' });
      expect(closed.body.closedAt).toBeTruthy();
      const after = (await listFor('cohabA')).find((p) => p.id === poll.id) as Poll;
      expect(after.results?.map((r) => r.votes)).toEqual([2, 1, 0]);
      expect(after.votes).toBe(3);
    });

    test('en una encuesta el vecino ve si ya votó', async () => {
      const poll = await publish({ kind: 'per_person' });
      await vote('ownerA', poll, 0).expect(201);
      expect((await listFor('ownerA')).find((p) => p.id === poll.id)).toMatchObject({ voted: true });
      expect((await listFor('cohabA')).find((p) => p.id === poll.id)).toMatchObject({ voted: false });
    });

    test('cerrada, no admite votos; se cierra una sola vez y queda auditado', async () => {
      const poll = await publish();
      await post('adminA', `polls/${poll.id}/close`).expect(201);
      const late = await vote('ownerA', poll, 0, uf10);
      expect(late.status).toBe(409);
      expect(late.body.message).toBe('La votación está cerrada.');
      const again = await post('adminA', `polls/${poll.id}/close`);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('La votación ya está cerrada.');
      expect((await auditOf('poll.close')).find((a) => a.detail.pollId === poll.id)).toBeTruthy();
      await post('ownerA', `polls/${poll.id}/close`).expect(403);
    });

    test('al llegar la fecha de cierre se cierra sola', async () => {
      const poll = await publish();
      const [{ id }] = await sql(
        barrioA,
        `insert into polls (community_id, title, kind, closes_at, created_by, created_by_name, created_at)
         values ($1, 'Vieja', 'per_person', now() - interval '1 hour', $2, 'Alguien', now() - interval '2 days')
         returning id`,
        [barrioA, users.adminA.id],
      );
      const [option] = await sql(
        barrioA,
        `insert into poll_options (community_id, poll_id, position, label) values ($1, $2, 1, 'Sí'), ($1, $2, 2, 'No')
         returning id`,
        [barrioA, id],
      );
      const late = await post('ownerA', `polls/${id}/votes`, { optionId: option.id });
      expect(late.status).toBe(409);
      const listed = (await listFor('ownerA')).find((p) => p.id === id) as Poll;
      expect(listed.status).toBe('closed');
      expect(listed).toMatchObject({ closedByName: null });
      expect(listed.closedAt).not.toBeNull();
      expect(new Date(listed.closedAt as string).getTime()).toBeLessThan(Date.now());
      expect(listed.results).not.toBeNull();
      expect((await listFor('ownerA')).find((p) => p.id === poll.id)?.status).toBe('open');
    });

    test('el vecino deja de ver una votación 60 días después del cierre; la administración la sigue viendo', async () => {
      const [old] = await sql(
        barrioA,
        `insert into polls (community_id, title, kind, closes_at, created_by, created_by_name, created_at)
         values ($1, 'Del año pasado', 'per_person', now() - interval '61 days', $2, 'Alguien', now() - interval '70 days')
         returning id`,
        [barrioA, users.adminA.id],
      );
      expect((await listFor('ownerA')).map((p) => p.id)).not.toContain(old.id);
      expect((await listFor('adminA')).map((p) => p.id)).toContain(old.id);
    });

    test('la guardia no ve las votaciones y otro barrio tampoco', async () => {
      await publish();
      await get('guardA', 'polls').expect(403);
      expect((await get('adminB', 'polls', barrioB).expect(200)).body).toEqual([]);
    });

    test('un voto no se modifica ni se borra, y la boleta no dice quién votó', async () => {
      const poll = await publish({ kind: 'per_person' });
      await vote('ownerA', poll, 0).expect(201);
      for (const table of ['poll_participations', 'poll_ballots']) {
        await expect(
          sql(barrioA, `update ${table} set poll_id = poll_id where poll_id = $1`, [poll.id]),
        ).rejects.toThrow();
        await expect(sql(barrioA, `delete from ${table} where poll_id = $1`, [poll.id])).rejects.toThrow();
      }
      const [ballot] = await sql<Record<string, unknown>>(barrioA, 'select * from poll_ballots where poll_id = $1', [
        poll.id,
      ]);
      expect(Object.keys(ballot).sort()).toEqual(['community_id', 'id', 'option_id', 'poll_id', 'weight']);
    });
  });
});
