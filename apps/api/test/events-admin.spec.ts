import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Eventos del barrio para la administración y el jefe de seguridad: qué festejos hay en un
 * período, de qué UF, quién los armó, cuántos invitados y cuántos llegaron. Solo se leen: los arma
 * y los cambia el residente.
 */
describe('eventos del barrio para la administración', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf30: string;
  let uf31: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Body = Record<string, unknown>;
  type Listed = { from: string; to: string; events: (Body & { id: string })[] };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const list = (who: string, query: Record<string, string> = {}, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/events`)
      .query(query)
      .set(as(who));

  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const resident = async (userId: string, fullName: string, lotId: string, barrio = barrioA) => {
    const [person] = await sql(
      barrio,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrio, fullName, userId],
    );
    await sql(
      barrio,
      `insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner') returning id`,
      [barrio, lotId, person.id],
    );
  };
  const newEvent = async (who: string, lotId: string, over: Body = {}, barrio = barrioA) => {
    const res = await api()
      .post(`${base(barrio)}/lots/${lotId}/events`)
      .set(as(who))
      .send({
        title: 'Cumpleaños de Sofi',
        date: addDays(today, 1),
        timeFrom: '20:00',
        timeUntil: '23:30',
        guests: [{ fullName: 'Ana Invitada', documentNumber: '30111222' }, { fullName: 'Beto Invitado' }],
        ...over,
      });
    expect(res.status).toBe(201);
    return res.body as Body & { id: string };
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    uf30 = await newLot('30');
    uf31 = await newLot('31');
    const ufB = await newLot('90', barrioB);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      owner31: await createUser(db, { role: 'owner', communityId: barrioA }),
      ownerB: await createUser(db, { role: 'owner', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.ownerA.id, 'Olga Anfitriona', uf30);
    await resident(users.owner31.id, 'Omar Treintayuno', uf31);
    await resident(users.ownerB.id, 'Berta de Otro Barrio', ufB, barrioB);
    await newEvent('ownerB', ufB, { title: 'Fiesta de otro barrio' }, barrioB);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('sin fechas trae de hoy a 30 días, con la UF, quién lo armó y la lista', async () => {
    const party = await newEvent('ownerA', uf30);
    const res = await list('adminA');
    expect(res.status).toBe(200);
    const body = res.body as Listed;
    expect({ from: body.from, to: body.to }).toEqual({ from: today, to: addDays(today, 30) });
    expect(body.events.find((e) => e.id === party.id)).toMatchObject({
      lotCode: '30',
      title: 'Cumpleaños de Sofi',
      date: addDays(today, 1),
      timeFrom: '20:00',
      timeUntil: '23:30',
      createdByName: 'Olga Anfitriona',
      state: 'upcoming',
      hostCurrent: true,
      guests: [
        expect.objectContaining({ fullName: 'Ana Invitada', documentNumber: '30111222', arrivedAt: null }),
        expect.objectContaining({ fullName: 'Beto Invitado', documentNumber: null, arrivedAt: null }),
      ],
    });
  });

  test('ordenados por cuándo empiezan, de todas las UF, y nunca de otro barrio', async () => {
    const later = await newEvent('owner31', uf31, { title: 'Asado', date: addDays(today, 5) });
    const sooner = await newEvent('owner31', uf31, { title: 'Reunión', date: addDays(today, 2) });
    const events = (await list('adminA')).body.events as { id: string; title: string }[];
    const ids = events.map((e) => e.id);
    expect(ids.indexOf(sooner.id)).toBeLessThan(ids.indexOf(later.id));
    expect(events.map((e) => e.title)).not.toContain('Fiesta de otro barrio');
  });

  test('un período elegido trae los que empiezan esos días, también los cancelados', async () => {
    const far = await newEvent('owner31', uf31, { title: 'Casamiento', date: addDays(today, 60) });
    await api().post(`${base()}/events/${far.id}/cancel`).set(as('owner31')).expect(201);
    const inside = (await list('adminA', { from: addDays(today, 59), to: addDays(today, 61) })).body as Listed;
    expect(inside.events.map((e) => [e.id, e.state])).toEqual([[far.id, 'cancelled']]);
    const outside = (await list('adminA', { from: addDays(today, 62), to: addDays(today, 70) })).body as Listed;
    expect(outside.events).toEqual([]);
  });

  test('un período al revés o con una sola fecha no busca y dice por qué', async () => {
    const reversed = await list('adminA', { from: addDays(today, 5), to: today });
    expect(reversed.status).toBe(400);
    expect(reversed.body.errors).toEqual([{ field: 'to', message: 'El período está al revés' }]);
    const half = await list('adminA', { from: today });
    expect(half.status).toBe(400);
    expect(half.body.errors).toEqual([{ field: 'to', message: 'Indicá desde y hasta' }]);
  });

  test('lo ven la administración, su personal y el jefe de seguridad', async () => {
    for (const who of ['adminA', 'staffA', 'chiefA']) expect((await list(who)).status).toBe(200);
  });

  test('la guardia y los vecinos no ven los eventos de todo el barrio', async () => {
    for (const who of ['guardA', 'ownerA']) expect((await list(who)).status).toBe(403);
  });

  test('sin sesión no hay eventos', async () => {
    expect((await api().get(`${base()}/events`)).status).toBe(401);
  });
});
