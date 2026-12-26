import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Votación por superficie: una votación por UF puede contar cada voto por los metros cuadrados de
 * la UF (`lots.area_m2`, que se carga en el padrón). Funciona como la de coeficiente: lo habilitado
 * queda fijo al publicar, la UF sin superficie no vota y el quórum y la mayoría se piden en m².
 */
describe('votaciones por superficie', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let sinSuperficie: string;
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
  const patch = (who: string, path: string, body: Body = {}) =>
    api().patch(`/communities/${barrio}/${path}`).set(as(who)).send(body);
  const get = (who: string, path: string) => api().get(`/communities/${barrio}/${path}`).set(as(who));
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const QUESTION = { title: '¿Hacemos la pileta nueva?', kind: 'per_unit', options: ['Sí', 'No'] };
  const publish = async (body: Body = {}, who = 'admin', b = barrio) => {
    const res = await post(who, 'polls', { ...QUESTION, closesAt: inDays(7), ...body }, b);
    return res;
  };
  const vote = (who: string, poll: Poll, option: number, lot: string) =>
    post(who, `polls/${poll.id}/votes`, { optionId: poll.options[option].id, lotId: lots[lot] });
  const close = async (poll: Poll) => (await post('admin', `polls/${poll.id}/close`).expect(201)).body as Poll;
  const lot = async (code: string, area: number | null, b = barrio) =>
    (await sql('insert into lots (community_id, code, area_m2) values ($1, $2, $3) returning id', [b, code, area], b))[0]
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
    barrio = await createCommunity(db, { name: 'Barrio de las Superficies' });
    sinSuperficie = await createCommunity(db, { name: 'Barrio sin Superficies' });
    // Habilitadas: 1, 2, 3 (con residente). La 3 no tiene superficie; la 4 no tiene a nadie.
    lots['1'] = await lot('1', 1200);
    lots['2'] = await lot('2', 800);
    lots['3'] = await lot('3', null);
    lots['4'] = await lot('4', 600);
    Object.assign(users, {
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
      v1: await createUser(db, { role: 'owner', communityId: barrio }),
      v2: await createUser(db, { role: 'owner', communityId: barrio }),
      v3: await createUser(db, { role: 'owner', communityId: barrio }),
      adminSin: await createUser(db, { role: 'community_admin', communityId: sinSuperficie }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    for (const n of ['1', '2', '3']) await resident(users[`v${n}`].id, lots[n]);
    await lot('9', null, sinSuperficie);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la administración carga y corrige la superficie de la UF en el padrón', async () => {
    const extra = await lot('7', null);
    const res = await patch('admin', `lots/${extra}`, { areaM2: 950.5 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ areaM2: 950.5 });
    expect((await get('admin', `lots/${extra}`).expect(200)).body).toMatchObject({ areaM2: 950.5 });
    const bad = await patch('admin', `lots/${extra}`, { areaM2: 0 });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('La superficie tiene que ser más de 0 m².');
    expect((await patch('admin', `lots/${extra}`, { areaM2: null })).body).toMatchObject({ areaM2: null });
    const [audit] = await sql<{ detail: Body }>(
      `select detail from audit_log where action = 'lot.update' and entity_id = $1 order by at limit 1`,
      [extra],
    );
    expect(audit.detail).toMatchObject({ changed: ['areaM2'] });
  });

  test('una votación por superficie fija las UF habilitadas y sus m² al publicar', async () => {
    const res = await publish({ weighting: 'area', quorumPercent: 50 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      weighting: 'area',
      eligibleUnits: 3,
      eligibleShare: 2000,
      participation: { units: 0, share: 0 },
      quorumReached: false,
    });
  });

  test('cada voto cuenta por los m² de su UF y gana la más votada en m²', async () => {
    const poll = (await publish({ weighting: 'area' })).body as Poll;
    await vote('v1', poll, 1, '1').expect(201);
    await vote('v2', poll, 0, '2').expect(201);
    const closed = await close(poll);
    expect(closed.results).toEqual([
      expect.objectContaining({ label: 'Sí', votes: 1, weight: 800 }),
      expect.objectContaining({ label: 'No', votes: 1, weight: 1200 }),
    ]);
    expect(closed.winnerOptionId).toBe(poll.options[1].id);
    expect(closed.participation).toMatchObject({ units: 2, share: 2000 });
  });

  test('una UF sin superficie cargada no vota en una votación por superficie', async () => {
    const poll = (await publish({ weighting: 'area' })).body as Poll;
    const res = await vote('v3', poll, 0, '3');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('La UF 3 no tiene la superficie cargada: no vota en una votación por superficie.');
  });

  test('sin superficies cargadas no se publica, y es solo para votaciones por UF', async () => {
    const none = await publish({ weighting: 'area' }, 'adminSin', sinSuperficie);
    expect(none.status).toBe(400);
    expect(none.body.message).toBe('Cargá la superficie de las UF en el padrón antes de votar por superficie.');
    const perPerson = await publish({ weighting: 'area', kind: 'per_person' });
    expect(perPerson.status).toBe(400);
    expect(JSON.stringify(perPerson.body)).toContain('Por superficie se vota solo en una votación por UF.');
  });
});
