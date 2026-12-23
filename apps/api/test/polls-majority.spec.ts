import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Mayorías especiales: una votación por UF puede pedir, para que una opción gane, más de la mitad,
 * dos tercios o todos, contados sobre los votos emitidos o sobre todas las UF habilitadas al
 * publicar (o su coeficiente, si se vota por coeficiente). Sin mayoría especial, gana la más votada.
 */
describe('votaciones con mayorías especiales', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  const lots: Record<string, string> = {};
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  type Body = Record<string, unknown>;
  type Poll = Body & { id: string; options: { id: string; label: string }[] };
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const QUESTION = { title: '¿Cambiamos el reglamento?', kind: 'per_unit', options: ['Sí', 'No'] };
  const publish = async (body: Body = {}) => {
    const res = await api()
      .post(`/communities/${barrio}/polls`)
      .set(as('admin'))
      .send({ ...QUESTION, closesAt: inDays(7), ...body });
    expect(res.status).toBe(201);
    return res.body as Poll;
  };
  /** Vota cada UF la opción indicada: { '1': 0, '2': 1 } */
  const votes = async (poll: Poll, choices: Record<string, number>) => {
    for (const [n, option] of Object.entries(choices)) {
      await api()
        .post(`/communities/${barrio}/polls/${poll.id}/votes`)
        .set(as(`v${n}`))
        .send({ optionId: poll.options[option].id, lotId: lots[n] })
        .expect(201);
    }
  };
  const close = async (poll: Poll) =>
    (await api().post(`/communities/${barrio}/polls/${poll.id}/close`).set(as('admin')).expect(201)).body as Poll;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio de las Mayorías' });
    // Cuatro UF habilitadas, con coeficientes 50, 25, 15 y 10.
    const shares: Record<string, number> = { '1': 50, '2': 25, '3': 15, '4': 10 };
    users.admin = await createUser(db, { role: 'community_admin', communityId: barrio });
    for (const [n, share] of Object.entries(shares)) {
      [{ id: lots[n] }] = await sql('insert into lots (community_id, code, fee_share) values ($1, $2, $3) returning id', [
        barrio,
        n,
        share,
      ]);
      users[`v${n}`] = await createUser(db, { role: 'owner', communityId: barrio });
      const [person] = await sql('insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
        barrio,
        `Vecino ${n}`,
        users[`v${n}`].id,
      ]);
      await sql(`insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')`, [
        barrio,
        lots[n],
        person.id,
      ]);
    }
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('sin decir nada gana la más votada, como siempre', async () => {
    const poll = await publish();
    expect(poll).toMatchObject({ majority: 'plurality', majorityBase: 'votes', majorityReached: null });
    await votes(poll, { '1': 0, '2': 0, '3': 1 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: poll.options[0].id, majorityReached: null });
  });

  test('más de la mitad de los votos: la mitad justa no alcanza', async () => {
    const poll = await publish({ options: ['A', 'B', 'C'], majority: 'absolute' });
    await votes(poll, { '1': 0, '2': 0, '3': 1, '4': 2 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: null, majorityReached: false });
  });

  test('más de la mitad de los votos: tres de cuatro gana', async () => {
    const poll = await publish({ majority: 'absolute' });
    await votes(poll, { '1': 1, '2': 1, '3': 1, '4': 0 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: poll.options[1].id, majorityReached: true });
  });

  test('dos tercios de los votos: dos de tres justo alcanza', async () => {
    const poll = await publish({ majority: 'two_thirds' });
    await votes(poll, { '1': 0, '2': 0, '3': 1 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: poll.options[0].id, majorityReached: true });
  });

  test('dos tercios de todas las UF habilitadas: los que no votaron cuentan en contra', async () => {
    const poll = await publish({ majority: 'two_thirds', majorityBase: 'eligible' });
    await votes(poll, { '1': 0, '2': 0 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: null, majorityReached: false });

    const enough = await publish({ majority: 'two_thirds', majorityBase: 'eligible' });
    await votes(enough, { '1': 0, '2': 0, '3': 0 });
    expect(await close(enough)).toMatchObject({ winnerOptionId: enough.options[0].id, majorityReached: true });
  });

  test('por coeficiente, la mayoría se cuenta sobre el coeficiente', async () => {
    // Sí junta 50 de 90 votado: más que No (40) pero no dos tercios.
    const poll = await publish({ weighting: 'share', majority: 'two_thirds' });
    await votes(poll, { '1': 0, '2': 1, '3': 1 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: null, majorityReached: false });

    // 75 de 100 habilitado: dos tercios del total.
    const total = await publish({ weighting: 'share', majority: 'two_thirds', majorityBase: 'eligible' });
    await votes(total, { '1': 0, '2': 0 });
    expect(await close(total)).toMatchObject({ winnerOptionId: total.options[0].id, majorityReached: true });
  });

  test('unanimidad: un voto en contra alcanza para que no gane', async () => {
    const poll = await publish({ majority: 'unanimous' });
    await votes(poll, { '1': 0, '2': 0, '3': 0, '4': 1 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: null, majorityReached: false });

    const all = await publish({ majority: 'unanimous' });
    await votes(all, { '1': 0, '2': 0, '3': 0 });
    expect(await close(all)).toMatchObject({ winnerOptionId: all.options[0].id, majorityReached: true });
  });

  test('sin quórum no gana nadie aunque haya mayoría', async () => {
    const poll = await publish({ majority: 'absolute', quorumPercent: 75 });
    await votes(poll, { '1': 0, '2': 0 });
    expect(await close(poll)).toMatchObject({ winnerOptionId: null, quorumReached: false });
  });

  test('mientras está abierta, nadie sabe si hay mayoría', async () => {
    const poll = await publish({ majority: 'absolute' });
    await votes(poll, { '1': 0 });
    const seen = (await api().get(`/communities/${barrio}/polls`).set(as('admin')).expect(200)).body.find(
      (p: Poll) => p.id === poll.id,
    );
    expect(seen).toMatchObject({ majority: 'absolute', majorityReached: null, winnerOptionId: null });
  });

  test('la mayoría queda en la auditoría', async () => {
    const poll = await publish({ majority: 'two_thirds', majorityBase: 'eligible' });
    const [audit] = await sql<{ detail: Body }>(
      `select detail from audit_log where action = 'poll.create' and entity_id = $1`,
      [poll.id],
    );
    expect(audit.detail).toMatchObject({ majority: 'two_thirds', majorityBase: 'eligible' });
  });

  test.each([
    [{ kind: 'per_person', majority: 'absolute' }, 'Las mayorías especiales son para las votaciones por UF.'],
    [{ kind: 'per_person', majorityBase: 'eligible' }, 'Las mayorías especiales son para las votaciones por UF.'],
    [{ majority: 'tres_cuartos' }, null],
    [{ majorityBase: 'presentes' }, null],
  ])('rechaza una mayoría mal pedida: %j', async (change, message) => {
    const res = await api()
      .post(`/communities/${barrio}/polls`)
      .set(as('admin'))
      .send({ ...QUESTION, closesAt: inDays(7), ...change });
    expect(res.status).toBe(400);
    if (message) expect(JSON.stringify(res.body)).toContain(message);
  });
});
