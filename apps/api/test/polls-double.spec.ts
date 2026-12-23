import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Doble exigencia: una votación por UF que se cuenta por UF y por coeficiente a la vez, como pide
 * el reglamento de muchos consorcios. Tiene que llegar al quórum de las dos maneras, la opción que
 * gana tiene que ser la más votada de las dos maneras y, si hay mayoría especial, juntarla en las
 * dos. Votan solo las UF con coeficiente, y las habilitadas son las que lo tienen.
 */
describe('votaciones con doble exigencia de UF y coeficiente', () => {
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
    barrio = await createCommunity(db, { name: 'Barrio de la Doble Mayoría' });
    sinCoeficientes = await createCommunity(db, { name: 'Barrio sin Coeficientes Dobles' });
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

  const both = (body: Body = {}) => publish({ weighting: 'both', ...body });

  test('fija como habilitadas solo las UF con residente y coeficiente, y lo audita', async () => {
    const poll = await both({ quorumPercent: 50 });
    expect(poll).toMatchObject({
      weighting: 'both',
      eligibleUnits: 3,
      eligibleShare: 90,
      participation: { units: 0, share: 0 },
      quorumReached: false,
    });
    const [audit] = await sql<{ detail: Body }>(
      `select detail from audit_log where action = 'poll.create' and entity_id = $1`,
      [poll.id],
    );
    expect(audit.detail).toMatchObject({ weighting: 'both' });
  });

  test('sin coeficientes cargados no se publica', async () => {
    const res = await post('adminSin', 'polls', { ...QUESTION, closesAt: inDays(7), weighting: 'both' }, sinCoeficientes);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Cargá el coeficiente de las UF en Expensas antes de votar por coeficiente.');
  });

  test('es solo para votaciones por UF', async () => {
    const res = await post('admin', 'polls', { ...QUESTION, kind: 'per_person', closesAt: inDays(7), weighting: 'both' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('Por coeficiente se vota solo en una votación por UF.');
  });

  test('una UF sin coeficiente no vota', async () => {
    const res = await vote('v4', await both(), 0, '4');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('La UF 4 no tiene coeficiente cargado: no vota en una votación por coeficiente.');
  });

  test('cuenta cada opción de las dos maneras y gana la que gana en las dos', async () => {
    const poll = await both();
    await vote('v1', poll, 0, '1').expect(201);
    await vote('v2', poll, 0, '2').expect(201);
    await vote('v3', poll, 1, '3').expect(201);
    const closed = await close(poll);
    expect(closed.results!.map((r) => [r.votes, r.weight])).toEqual([
      [2, 75],
      [1, 15],
    ]);
    expect(closed).toMatchObject({ participation: { units: 3, share: 90 }, countsAgree: true });
    expect(closed.winnerOptionId).toBe(poll.options[0].id);
  });

  test('si por UF gana una y por coeficiente otra, no gana nadie', async () => {
    const poll = await both();
    // Por UF: «No» 2 a 1. Por coeficiente: «Sí» 50 a 40.
    await vote('v1', poll, 0, '1').expect(201);
    await vote('v2', poll, 1, '2').expect(201);
    await vote('v3', poll, 1, '3').expect(201);
    const closed = await close(poll);
    expect(closed).toMatchObject({ countsAgree: false, winnerOptionId: null });
  });

  test('el quórum se pide de las dos maneras', async () => {
    // 50 %: la UF 1 sola junta 50 de 90 de coeficiente (55 %) pero 1 de 3 UF (33 %).
    const poll = await both({ quorumPercent: 50 });
    await vote('v1', poll, 0, '1').expect(201);
    expect(await close(poll)).toMatchObject({ quorumReached: false, winnerOptionId: null });

    // Las UF 2 y 3 juntan 2 de 3 UF (66 %) pero 40 de 90 (44 %).
    const other = await both({ quorumPercent: 50 });
    await vote('v2', other, 0, '2').expect(201);
    await vote('v3', other, 0, '3').expect(201);
    expect(await close(other)).toMatchObject({ quorumReached: false, winnerOptionId: null });

    const enough = await both({ quorumPercent: 50 });
    await vote('v1', enough, 0, '1').expect(201);
    await vote('v2', enough, 0, '2').expect(201);
    expect(await close(enough)).toMatchObject({ quorumReached: true, winnerOptionId: enough.options[0].id });
  });

  test('la mayoría especial se pide de las dos maneras', async () => {
    // Dos tercios de lo votado: «Sí» junta 2 de 3 UF (justo) y 65 de 90 de coeficiente (72 %).
    const poll = await both({ majority: 'two_thirds' });
    await vote('v1', poll, 0, '1').expect(201);
    await vote('v3', poll, 0, '3').expect(201);
    await vote('v2', poll, 1, '2').expect(201);
    expect(await close(poll)).toMatchObject({ majorityReached: true, winnerOptionId: poll.options[0].id });

    // Dos tercios de lo habilitado: «Sí» con la UF 1 sola junta 50 de 90 (55 %) y 1 de 3 UF.
    const short = await both({ majority: 'two_thirds', majorityBase: 'eligible' });
    await vote('v1', short, 0, '1').expect(201);
    expect(await close(short)).toMatchObject({ majorityReached: false, winnerOptionId: null });

    // Más de la mitad de lo habilitado: las UF 2 y 3 son 2 de 3 UF pero 40 de 90 de coeficiente.
    const half = await both({ majority: 'absolute', majorityBase: 'eligible' });
    await vote('v2', half, 0, '2').expect(201);
    await vote('v3', half, 0, '3').expect(201);
    expect(await close(half)).toMatchObject({ majorityReached: false, winnerOptionId: null });
  });

  test('en una votación de una sola manera, countsAgree no aplica', async () => {
    const poll = await publish({ weighting: 'share' });
    await vote('v1', poll, 0, '1').expect(201);
    expect(await close(poll)).toMatchObject({ countsAgree: null });
  });
});
