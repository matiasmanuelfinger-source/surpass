import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/authz/permissions';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';


interface Copy {
  created: number;
  skipped: { guardName: string; date: string; from: string; until: string; reason: string }[];
}

/**
 * Cuadrante que se repite: el jefe de seguridad arma una semana y la copia a las siguientes, en
 * vez de cargar turno por turno. Lo que ya estaba cargado no se pisa: ese turno se saltea y se
 * dice por qué.
 */
describe('copiar la semana del cuadrante', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let postId: string;
  let otherPostId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = `/communities/`;
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrioA, async (tx) => (await tx.query<R>(text, params)).rows);
  const post = (who: string, path: string, body: Record<string, unknown> = {}) =>
    api().post(`${base}${barrioA}/${path}`).set(as(who)).send(body);
  /** Un día en hora de Argentina, contado desde hoy. */
  const day = (offset = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
      new Date(Date.now() + offset * 86_400_000),
    );
  let guardCounter = 0;
  const newGuard = async (role: Role = 'guard') => {
    const name = `guard${++guardCounter}`;
    users[name] = await createUser(db, { role, communityId: barrioA });
    tokens[name] = await login(app, users[name]);
    return name;
  };
  const plan = async (who: string, body: Record<string, unknown>) => {
    const res = await post('chiefA', 'duty-slots', { userId: users[who].id, guardPostId: postId, ...body });
    expect(res.status).toBe(201);
    return res.body as { id: string };
  };
  /** Cada prueba usa su propia semana, lejos en el futuro, para no pisarse con las otras. */
  let weekCounter = 0;
  const newWeek = () => 30 + 70 * weekCounter++;
  const slotsOf = async (who: string) =>
    (
      await sql<{ date: string; from: string; until: string; post: string | null }>(
        `select to_char(starts_at at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') as date,
                to_char(starts_at at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') as "from",
                to_char(ends_at at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') as until,
                guard_post_id::text as post
           from duty_slots where user_id = $1 and cancelled_at is null order by starts_at`,
        [users[who].id],
      )
    ).map((s) => `${s.date} ${s.from}-${s.until}${s.post === otherPostId ? ' (otro puesto)' : ''}`);
  const copy = (from: string, weeks: number, who = 'chiefA') => post(who, 'duty-slots/copy-week', { from, weeks });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio del Cuadrante Repetido' });
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [{ id: postId }, { id: otherPostId }] = await sql(
      `insert into guard_posts (community_id, gate_id, name) values ($1, $2, 'Garita 1'), ($1, $2, 'Garita 2') returning id`,
      [barrioA, gate],
    );
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('copia los turnos de la semana a las siguientes, con los mismos días, horas y puestos', async () => {
    const w = newWeek();
    const ana = await newGuard();
    await plan(ana, { date: day(w), from: '08:00', until: '16:00' });
    await plan(ana, { date: day(w + 2), from: '22:00', until: '06:00', guardPostId: otherPostId });
    // Fuera de la semana: no se copia.
    await plan(ana, { date: day(w + 7), from: '18:00', until: '20:00' });
    const res = await copy(day(w), 2).expect(201);
    expect(res.body).toEqual({ created: 4, skipped: [] });
    expect(await slotsOf(ana)).toEqual([
      `${day(w)} 08:00-16:00`,
      `${day(w + 2)} 22:00-06:00 (otro puesto)`,
      `${day(w + 7)} 08:00-16:00`,
      `${day(w + 7)} 18:00-20:00`,
      `${day(w + 9)} 22:00-06:00 (otro puesto)`,
      `${day(w + 14)} 08:00-16:00`,
      `${day(w + 16)} 22:00-06:00 (otro puesto)`,
    ]);
    const audit = await sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      `select detail, actor_user_id from audit_log where community_id = $1 and action = 'duty_slot.copy_week' order by id desc limit 1`,
      [barrioA],
    );
    expect(audit[0]).toMatchObject({ actor_user_id: users.chiefA.id, detail: { from: day(w), weeks: 2, created: 4, skipped: 0 } });
  });

  test('lo que ya estaba cargado no se pisa: ese turno se saltea y se dice', async () => {
    const w = newWeek();
    const beto = await newGuard();
    await plan(beto, { date: day(w), from: '08:00', until: '16:00' });
    await plan(beto, { date: day(w + 7), from: '12:00', until: '20:00' });
    const res = await copy(day(w), 1).expect(201);
    expect(res.body).toEqual({
      created: 0,
      skipped: [
        {
          guardName: 'Usuario de Prueba',
          date: day(w + 7),
          from: '08:00',
          until: '16:00',
          reason: 'Ya tiene un turno en ese horario.',
        },
      ],
    });
  });

  test('copiar dos veces no duplica', async () => {
    const w = newWeek();
    const caro = await newGuard();
    await plan(caro, { date: day(w + 1), from: '06:00', until: '14:00' });
    await copy(day(w), 1).expect(201);
    const again = await copy(day(w), 1).expect(201);
    expect(again.body.created).toBe(0);
    expect(again.body.skipped).toHaveLength(1);
    expect(await slotsOf(caro)).toHaveLength(2);
  });

  test('no copia lo quitado del cuadrante, ni a quien ya no es de la guardia, ni a un puesto dado de baja', async () => {
    const w = newWeek();
    const dani = await newGuard();
    const eva = await newGuard();
    const fede = await newGuard();
    const removed = await plan(dani, { date: day(w), from: '08:00', until: '16:00' });
    await post('chiefA', `duty-slots/${removed.id}/cancel`).expect(201);
    await plan(eva, { date: day(w + 1), from: '08:00', until: '16:00' });
    await db.query('delete from role_assignments where user_id = $1', [users[eva].id]);
    await plan(fede, { date: day(w + 2), from: '08:00', until: '16:00', guardPostId: otherPostId });
    const retired = await db.withCommunity(barrioA, (tx) =>
      tx.query(`insert into guard_posts (community_id, gate_id, name) select community_id, gate_id, 'Garita temporal' from guard_posts where id = $1 returning id`, [postId]),
    );
    await plan(fede, { date: day(w + 3), from: '08:00', until: '16:00', guardPostId: retired.rows[0].id });
    await db.withCommunity(barrioA, (tx) => tx.query('update guard_posts set retired_at = now() where id = $1', [retired.rows[0].id]));

    const res = await copy(day(w), 1).expect(201);
    expect(res.body.created).toBe(1);
    expect((res.body as Copy).skipped.map((s) => [s.date, s.reason])).toEqual([
      [day(w + 8), 'Ya no es de la guardia del barrio.'],
      [day(w + 10), 'El puesto está dado de baja.'],
    ]);
    expect(await slotsOf(dani)).toEqual([]);
    expect(await slotsOf(fede)).toContain(`${day(w + 9)} 08:00-16:00 (otro puesto)`);
  });

  test('de una a ocho semanas', async () => {
    await copy(day(400), 0).expect(400);
    await copy(day(400), 9).expect(400);
    await post('chiefA', 'duty-slots/copy-week', { from: 'ayer', weeks: 1 }).expect(400);
  });

  test('la administración también copia; el supervisor no', async () => {
    await copy(day(500), 1, 'adminA').expect(201);
    await copy(day(500), 1, 'supervisorA').expect(403);
  });
});
