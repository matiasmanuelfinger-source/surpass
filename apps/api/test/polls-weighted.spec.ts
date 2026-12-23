import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Votaciones por coeficiente, con quórum, y su acta. Una votación por UF puede contar cada voto por
 * el coeficiente de expensas de la UF y pedir un quórum. Las UF habilitadas (las que tienen un
 * residente vigente) y su coeficiente quedan fijos al publicar. El resultado vale solo si se llegó
 * al quórum, y el acta sale al cerrar.
 */
describe('votaciones por coeficiente, con quórum y acta', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let sinCoeficientes: string;
  const lots: Record<string, string> = {};
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = [], b = barrio) =>
    db.withCommunity(b, async (tx) => (await tx.query<R>(text, params)).rows);
  type Body = Record<string, unknown>;
  type Poll = Body & {
    id: string;
    options: { id: string; label: string }[];
    results: { optionId: string; label: string; votes: number; weight: number | null }[] | null;
  };
  const post = (who: string, path: string, body: Body = {}, b = barrio) =>
    api().post(`/communities/${b}/${path}`).set(as(who)).send(body);
  const get = (who: string, path: string) => api().get(`/communities/${barrio}/${path}`).set(as(who));
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const QUESTION = { title: '¿Cambiamos el portón?', kind: 'per_unit', options: ['Sí', 'No'] };
  const publish = async (body: Body = {}) => {
    const res = await post('admin', 'polls', { ...QUESTION, closesAt: inDays(7), ...body });
    expect(res.status).toBe(201);
    return res.body as Poll;
  };
  const vote = (who: string, poll: Poll, option: number, lot: string) =>
    post(who, `polls/${poll.id}/votes`, { optionId: poll.options[option].id, lotId: lots[lot] });
  const close = async (poll: Poll) => (await post('admin', `polls/${poll.id}/close`).expect(201)).body as Poll;
  const lot = async (code: string, share: number | null, b = barrio) =>
    (await sql('insert into lots (community_id, code, fee_share) values ($1, $2, $3) returning id', [b, code, share], b))[0]
      .id;
  const resident = async (userId: string, lotId: string) => {
    const [person] = await sql(
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrio, `Vecino ${userId.slice(0, 4)}`, userId],
    );
    await sql(`insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')`, [
      barrio,
      lotId,
      person.id,
    ]);
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio del Consorcio' });
    sinCoeficientes = await createCommunity(db, { name: 'Barrio sin Coeficientes' });
    // Habilitadas: 1, 2, 3 y 4 (tienen residente). La 4 no tiene coeficiente; la 5 no tiene a nadie.
    lots['1'] = await lot('1', 50);
    lots['2'] = await lot('2', 25);
    lots['3'] = await lot('3', 15);
    lots['4'] = await lot('4', null);
    lots['5'] = await lot('5', 10);
    Object.assign(users, {
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
      staff: await createUser(db, { role: 'community_staff', communityId: barrio }),
      chief: await createUser(db, { role: 'security_chief', communityId: barrio }),
      v1: await createUser(db, { role: 'owner', communityId: barrio }),
      v2: await createUser(db, { role: 'owner', communityId: barrio }),
      v3: await createUser(db, { role: 'owner', communityId: barrio }),
      v4: await createUser(db, { role: 'owner', communityId: barrio }),
      adminSin: await createUser(db, { role: 'community_admin', communityId: sinCoeficientes }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    for (const n of ['1', '2', '3', '4']) await resident(users[`v${n}`].id, lots[n]);
    await lot('9', null, sinCoeficientes);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('publicar', () => {
    test('una votación por coeficiente con quórum fija las UF habilitadas y su coeficiente', async () => {
      const poll = await publish({ weighting: 'share', quorumPercent: 50 });
      expect(poll).toMatchObject({
        weighting: 'share',
        quorumPercent: 50,
        eligibleUnits: 4,
        eligibleShare: 90,
        participation: { units: 0, share: 0 },
        quorumReached: false,
        winnerOptionId: null,
      });
      const [audit] = await sql<{ detail: Body }>(
        `select detail from audit_log where action = 'poll.create' and entity_id = $1`,
        [poll.id],
      );
      expect(audit.detail).toMatchObject({ weighting: 'share', quorumPercent: 50 });
    });

    test('sin decir nada, es un voto por UF y sin quórum, como siempre', async () => {
      const poll = await publish();
      expect(poll).toMatchObject({
        weighting: 'unit',
        quorumPercent: null,
        eligibleUnits: 4,
        quorumReached: null,
        participation: { units: 0 },
      });
    });

    test.each([
      [{ kind: 'per_person', weighting: 'share' }, 'Por coeficiente se vota solo en una votación por UF.'],
      [{ kind: 'per_person', quorumPercent: 50 }, 'El quórum es para las votaciones por UF.'],
      [{ quorumPercent: 0 }, null],
      [{ quorumPercent: 101 }, null],
      [{ weighting: 'por_superficie' }, null],
    ])('rechaza una votación mal armada: %j', async (change, message) => {
      const res = await post('admin', 'polls', { ...QUESTION, closesAt: inDays(7), ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('sin coeficientes cargados no se publica una votación por coeficiente', async () => {
      const res = await post(
        'adminSin',
        'polls',
        { ...QUESTION, closesAt: inDays(7), weighting: 'share' },
        sinCoeficientes,
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Cargá el coeficiente de las UF en Expensas antes de votar por coeficiente.');
    });
  });

  describe('votar por coeficiente', () => {
    test('cada voto pesa el coeficiente de su UF y gana la opción con más coeficiente', async () => {
      const poll = await publish({ weighting: 'share' });
      await vote('v1', poll, 0, '1').expect(201);
      await vote('v2', poll, 1, '2').expect(201);
      await vote('v3', poll, 1, '3').expect(201);
      const live = (await get('admin', 'polls').expect(200)).body.find((p: Poll) => p.id === poll.id) as Poll;
      expect(live.results!.map((r) => [r.votes, r.weight])).toEqual([
        [1, 50],
        [2, 40],
      ]);
      expect(live.participation).toEqual({ units: 3, share: 90 });

      // Cambiar el coeficiente después no cambia lo votado.
      await sql('update lots set fee_share = 5 where id = $1', [lots['1']]);
      const closed = await close(poll);
      await sql('update lots set fee_share = 50 where id = $1', [lots['1']]);
      expect(closed.results!.map((r) => r.weight)).toEqual([50, 40]);
      expect(closed.winnerOptionId).toBe(poll.options[0].id);
    });

    test('la boleta guarda el coeficiente y no la UF', async () => {
      const poll = await publish({ weighting: 'share' });
      await vote('v2', poll, 0, '2').expect(201);
      const ballots = await sql<{ weight: string }>('select * from poll_ballots where poll_id = $1', [poll.id]);
      expect(ballots).toHaveLength(1);
      expect(Number(ballots[0].weight)).toBe(25);
      expect(JSON.stringify(ballots)).not.toContain(lots['2']);
    });

    test('una UF sin coeficiente no vota en una votación por coeficiente', async () => {
      const poll = await publish({ weighting: 'share' });
      const res = await vote('v4', poll, 0, '4');
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('La UF 4 no tiene coeficiente cargado: no vota en una votación por coeficiente.');
    });

    test('en una votación de un voto por UF, gana la que más UF juntó', async () => {
      const poll = await publish();
      await vote('v1', poll, 0, '1').expect(201);
      await vote('v2', poll, 1, '2').expect(201);
      await vote('v3', poll, 1, '3').expect(201);
      const closed = await close(poll);
      expect(closed.results!.map((r) => r.weight)).toEqual([null, null]);
      expect(closed.winnerOptionId).toBe(poll.options[1].id);
    });

    test('con empate no gana nadie', async () => {
      const poll = await publish();
      await vote('v1', poll, 0, '1').expect(201);
      await vote('v2', poll, 1, '2').expect(201);
      expect((await close(poll)).winnerOptionId).toBeNull();
    });
  });

  describe('quórum', () => {
    test('sin el quórum de UF, el resultado no vale y no gana nadie', async () => {
      const poll = await publish({ quorumPercent: 75 });
      await vote('v1', poll, 0, '1').expect(201);
      await vote('v2', poll, 0, '2').expect(201);
      const closed = await close(poll);
      expect(closed).toMatchObject({ quorumReached: false, winnerOptionId: null, participation: { units: 2 } });
    });

    test('con el quórum de UF justo, vale', async () => {
      const poll = await publish({ quorumPercent: 75 });
      for (const n of ['1', '2', '3']) await vote(`v${n}`, poll, 1, n).expect(201);
      const closed = await close(poll);
      expect(closed).toMatchObject({ quorumReached: true, winnerOptionId: poll.options[1].id });
    });

    test('por coeficiente, el quórum se cuenta sobre el coeficiente', async () => {
      const poll = await publish({ weighting: 'share', quorumPercent: 50 });
      await vote('v2', poll, 0, '2').expect(201);
      await vote('v3', poll, 0, '3').expect(201);
      // 40 de 90: no llega, aunque votaron 2 de las 3 UF con coeficiente.
      const closed = await close(poll);
      expect(closed).toMatchObject({ quorumReached: false, winnerOptionId: null, participation: { share: 40 } });
    });

    test('las UF habilitadas quedan fijas al publicar', async () => {
      const poll = await publish({ quorumPercent: 50 });
      const extra = await lot('6', 5);
      await resident(users.chief.id, extra);
      const later = (await get('admin', 'polls').expect(200)).body.find((p: Poll) => p.id === poll.id);
      expect(later.eligibleUnits).toBe(4);
    });

    test('mientras está abierta, los vecinos no ven cuántos votaron ni si se llegó', async () => {
      const poll = await publish({ quorumPercent: 50 });
      await vote('v1', poll, 0, '1').expect(201);
      const seen = (await get('v2', 'polls').expect(200)).body.find((p: Poll) => p.id === poll.id);
      expect(seen).toMatchObject({ participation: null, quorumReached: null, winnerOptionId: null, quorumPercent: 50 });
    });
  });

  describe('acta', () => {
    test('sale al cerrar, con el resultado y las UF que votaron, y queda auditada', async () => {
      const poll = await publish({ weighting: 'share', quorumPercent: 50 });
      const early = await get('admin', `polls/${poll.id}/minutes`);
      expect(early.status).toBe(409);
      expect(early.body.message).toBe('El acta sale cuando la votación cierra.');

      await vote('v3', poll, 1, '3').expect(201);
      await vote('v1', poll, 0, '1').expect(201);
      await close(poll);
      const res = await get('admin', `polls/${poll.id}/minutes`).expect(200);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.body).toMatchObject({
        poll: { id: poll.id, quorumReached: true, winnerOptionId: poll.options[0].id },
        votedLots: ['1', '3'],
      });
      expect(JSON.stringify(res.body)).not.toContain(lots['1']);
      const [audit] = await sql<{ detail: Body; actor_user_id: string }>(
        `select detail, actor_user_id from audit_log where action = 'poll.minutes' and entity_id = $1`,
        [poll.id],
      );
      expect(audit).toMatchObject({ actor_user_id: users.admin.id, detail: { pollId: poll.id } });
    });

    test('la ve la administración y su personal; los vecinos y la seguridad no', async () => {
      const poll = await publish();
      await close(poll);
      await get('staff', `polls/${poll.id}/minutes`).expect(200);
      await get('v1', `polls/${poll.id}/minutes`).expect(403);
      await get('chief', `polls/${poll.id}/minutes`).expect(403);
    });

    test('de otro barrio no existe', async () => {
      const res = await api()
        .get(`/communities/${sinCoeficientes}/polls/${(await publish()).id}/minutes`)
        .set(as('adminSin'));
      expect(res.status).toBe(404);
    });
  });
});
