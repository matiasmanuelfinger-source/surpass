import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { localToday, addDays } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Reservas del día en el puesto: la guardia ve qué espacios comunes están reservados hoy, para qué
 * UF, a qué hora y si ya están en uso, así sabe a quién esperar en el SUM o en la cancha. Las
 * canceladas no aparecen.
 */
describe('reservas del día en el puesto', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf20: string;
  let personId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Row = Record<string, unknown> & { id: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const list = (who: string, barrio = barrioA) => api().get(`/communities/${barrio}/guard/bookings`).set(as(who));

  /** Un espacio propio por reserva: así dos reservas de la prueba nunca se pisan. */
  const amenity = async (name: string, barrio = barrioA) =>
    (
      await sql(
        barrio,
        `insert into amenities (community_id, name, opens_at, closes_at, created_by)
         values ($1, $2, '00:00', '23:30', $3) returning id`,
        [barrio, name, users.ownerA.id],
      )
    )[0].id;

  /** Reserva cargada directo en la base con su comienzo y su fin, como timestamptz. */
  const booking = async (
    amenityName: string,
    startsAt: string,
    endsAt: string,
    opts: { cancelled?: boolean; note?: string; barrio?: string; lotId?: string; person?: string } = {},
  ) => {
    const barrio = opts.barrio ?? barrioA;
    const amenityId = await amenity(amenityName, barrio);
    const [row] = await sql(
      barrio,
      `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, note, booked_by,
                                     booked_by_person_id, booked_by_name, cancelled_at, cancelled_by, cancelled_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'Rosa Reservante',
               case when $9 then now() end, case when $9 then $7::uuid end, case when $9 then 'Rosa Reservante' end)
       returning id`,
      [
        barrio,
        amenityId,
        opts.lotId ?? uf20,
        startsAt,
        endsAt,
        opts.note ?? null,
        users.ownerA.id,
        opts.person ?? personId,
        opts.cancelled ?? false,
      ],
    );
    return row.id;
  };
  /** Día y hora de Argentina como instante, para cargar reservas a horas fijas. */
  const at = (date: string, time: string) => `${date}T${time}:00-03:00`;
  const minutesFromNow = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    uf20 = (await sql(barrioA, `insert into lots (community_id, code) values ($1, '20') returning id`, [barrioA]))[0]
      .id;
    Object.assign(users, {
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    personId = (
      await sql(
        barrioA,
        `insert into persons (community_id, full_name, user_id) values ($1, 'Rosa Reservante', $2) returning id`,
        [barrioA, users.ownerA.id],
      )
    )[0].id;
    await sql(
      barrioA,
      `insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner') returning id`,
      [barrioA, uf20, personId],
    );
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la guardia ve la reserva en uso con el espacio, la UF, quién reservó y la nota', async () => {
    const id = await booking('Cancha de tenis 1', minutesFromNow(-15), minutesFromNow(45), { note: 'Vienen 4 amigos' });
    const res = await list('guardA');
    expect(res.status).toBe(200);
    expect((res.body as Row[]).find((b) => b.id === id)).toEqual({
      id,
      amenityName: 'Cancha de tenis 1',
      lotCode: '20',
      from: expect.stringMatching(/^\d{2}:\d{2}$/),
      until: expect.stringMatching(/^\d{2}:\d{2}$/),
      startsAt: expect.any(String),
      endsAt: expect.any(String),
      bookedByName: 'Rosa Reservante',
      note: 'Vienen 4 amigos',
      state: 'in_use',
    });
  });

  test('una reserva de hoy dice si está por empezar, en uso o terminada', async () => {
    const startsAt = at(today, '12:00');
    const endsAt = at(today, '13:00');
    const id = await booking('Parrilla 2', startsAt, endsAt);
    const now = Date.now();
    const expected = now < Date.parse(startsAt) ? 'upcoming' : now < Date.parse(endsAt) ? 'in_use' : 'ended';
    const found = ((await list('guardA')).body as Row[]).find((b) => b.id === id);
    expect(found).toMatchObject({ from: '12:00', until: '13:00', state: expected });
  });

  test('no aparecen las de otro día, las canceladas ni las de otro barrio', async () => {
    const tomorrow = await booking('SUM de mañana', at(addDays(today, 1), '10:00'), at(addDays(today, 1), '11:00'));
    const yesterday = await booking('SUM de ayer', at(addDays(today, -1), '10:00'), at(addDays(today, -1), '11:00'));
    const cancelled = await booking('SUM cancelado', minutesFromNow(-10), minutesFromNow(50), { cancelled: true });
    const ids = ((await list('guardA')).body as Row[]).map((b) => b.id);
    expect(ids).not.toContain(tomorrow);
    expect(ids).not.toContain(yesterday);
    expect(ids).not.toContain(cancelled);
    expect((await list('guardB', barrioB)).body).toEqual([]);
  });

  test('van ordenadas por la hora de comienzo', async () => {
    const starts = ((await list('guardA')).body as Row[]).map((b) => Date.parse(b.startsAt as string));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(starts.length).toBeGreaterThanOrEqual(2);
  });

  test('las ven quienes registran movimientos en el puesto', async () => {
    for (const who of ['supervisorA', 'chiefA']) expect((await list(who)).status).toBe(200);
  });

  test('la administración y los vecinos no usan la vista del puesto', async () => {
    for (const who of ['adminA', 'ownerA']) expect((await list(who)).status).toBe(403);
  });

  test('una guardia de otro barrio no ve las reservas de este', async () => {
    expect((await list('guardB')).status).toBe(403);
  });
});
