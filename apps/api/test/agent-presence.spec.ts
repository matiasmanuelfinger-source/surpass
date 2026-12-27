import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/**
 * Si el agente del barrio está hablando con cada equipo. Cada vez que el agente entra con la clave
 * de un equipo queda anotado cuándo (a lo sumo una vez cada 30 segundos, porque pregunta por las
 * órdenes cada segundo). Soporte, la administración y el guardia del puesto ven si el equipo está
 * conectado: si el agente se calla más de 2 minutos, figura sin conexión.
 */
describe('conexión del agente con cada equipo', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let post: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  const device = async () => {
    const res = await api()
      .post(`/communities/${barrio}/devices`)
      .set(as('support'))
      .send({ guardPostId: post, name: 'Cámara ' + unique('c'), brand: 'hikvision', kind: 'plate_camera', direction: 'entry' });
    expect(res.status).toBe(201);
    return res.body as { id: string; key: string };
  };
  const listed = async (id: string, who = 'support') => {
    const res = await api().get(`/communities/${barrio}/devices`).set(as(who)).expect(200);
    return (res.body as { id: string; agentSeenAt: string | null; agentOnline: boolean }[]).find((d) => d.id === id)!;
  };
  const seenAt = async (id: string) =>
    (await sql<{ agent_seen_at: Date | null }>('select agent_seen_at from devices where id = $1', [id]))[0].agent_seen_at;
  const backdate = (id: string, seconds: number) =>
    sql(`update devices set agent_seen_at = now() - make_interval(secs => $2) where id = $1 returning id`, [id, seconds]);

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio del Agente' });
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
      guard: await createUser(db, { role: 'guard', communityId: barrio }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrio, 'Acceso del agente');
    [{ id: post }] = await sql('insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrio,
      gate,
      'Puesto del agente',
    ]);
    await api().post(`/communities/${barrio}/shifts`).set(as('guard')).send({ guardPostId: post }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('un equipo recién dado de alta figura sin conexión y sin fecha', async () => {
    const d = await device();
    expect(await listed(d.id)).toMatchObject({ agentSeenAt: null, agentOnline: false });
  });

  test('cuando el agente entra con la clave del equipo, figura conectado', async () => {
    const d = await device();
    await api().get('/device-agent/commands').set('x-device-key', d.key).expect(200);
    const row = await listed(d.id);
    expect(row.agentOnline).toBe(true);
    expect(Date.now() - new Date(row.agentSeenAt!).getTime()).toBeLessThan(60_000);
  });

  test('cualquier pedido del agente cuenta: la configuración, las lecturas y las órdenes', async () => {
    for (const call of [
      (key: string) => api().get('/device-agent/config').set('x-device-key', key),
      (key: string) => api().post('/device-agent/reads').set('x-device-key', key).send({ value: 'ZZ999ZZ' }),
    ]) {
      const d = await device();
      const res = await call(d.key);
      expect(res.status).toBeLessThan(300);
      expect(await seenAt(d.id)).not.toBeNull();
    }
  });

  test('con una clave equivocada no se anota nada', async () => {
    const d = await device();
    const wrong = d.key.slice(0, -4) + 'AAAA';
    await api().get('/device-agent/commands').set('x-device-key', wrong).expect(401);
    expect(await seenAt(d.id)).toBeNull();
  });

  test('se anota a lo sumo una vez cada 30 segundos', async () => {
    const d = await device();
    await backdate(d.id, 10);
    const before = await seenAt(d.id);
    await api().get('/device-agent/commands').set('x-device-key', d.key).expect(200);
    expect(await seenAt(d.id)).toEqual(before);
    await backdate(d.id, 40);
    const old = await seenAt(d.id);
    await api().get('/device-agent/commands').set('x-device-key', d.key).expect(200);
    expect((await seenAt(d.id))!.getTime()).toBeGreaterThan(old!.getTime());
  });

  test('pasados 2 minutos sin noticias del agente, figura sin conexión con la última vez', async () => {
    const d = await device();
    await backdate(d.id, 3 * 60);
    const row = await listed(d.id);
    expect(row.agentOnline).toBe(false);
    expect(row.agentSeenAt).not.toBeNull();
  });

  test('la administración y el guardia del puesto también lo ven', async () => {
    const d = await device();
    await api().get('/device-agent/commands').set('x-device-key', d.key).expect(200);
    expect((await listed(d.id, 'admin')).agentOnline).toBe(true);
    const res = await api().get(`/communities/${barrio}/guard/devices`).set(as('guard')).expect(200);
    const mine = (res.body as { id: string; agentOnline: boolean }[]).find((x) => x.id === d.id)!;
    expect(mine.agentOnline).toBe(true);
  });
});
