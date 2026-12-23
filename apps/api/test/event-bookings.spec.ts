import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

type Body = Record<string, unknown>;

/**
 * Evento en un espacio común: el residente arma el evento sobre una reserva de su UF (el SUM, por
 * ejemplo) y el horario tiene que quedar dentro de la reserva. El puesto ve dónde es, la reserva
 * dice qué evento tiene, y el vecino no cancela una reserva con un evento en pie.
 */
describe('eventos en un espacio común reservado', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let uf40: string;
  let uf41: string;
  let sum: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const day = addDays(localToday(), 7);

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = () => `/communities/${barrioA}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrioA, async (tx) => (await tx.query<R>(text, params)).rows);

  const newLot = async (code: string) =>
    (await sql('insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, code]))[0].id;
  const resident = async (who: string, fullName: string, lotId: string) => {
    users[who] = await createUser(db, { role: 'owner', communityId: barrioA });
    const [person] = await sql('insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
      barrioA,
      fullName,
      users[who].id,
    ]);
    await sql(`insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')`, [
      barrioA,
      lotId,
      person.id,
    ]);
    tokens[who] = await login(app, users[who]);
  };
  const book = async (who: string, lotId: string, from: string, until: string, date = day) => {
    const res = await api()
      .post(`${base()}/amenities/${sum}/bookings`)
      .set(as(who))
      .send({ lotId, date, from, until });
    expect(res.status).toBe(201);
    return res.body as { id: string };
  };
  const createEvent = (who: string, lotId: string, over: Body = {}) =>
    api()
      .post(`${base()}/lots/${lotId}/events`)
      .set(as(who))
      .send({ title: 'Cumple ' + unique('e'), date: day, timeFrom: '20:00', timeUntil: '23:00', guests: [], ...over });
  const cancelBooking = (who: string, id: string, reason?: string) =>
    api().post(`${base()}/bookings/${id}/cancel`).set(as(who)).send(reason ? { reason } : {});
  const cancelEvent = (who: string, id: string) =>
    api().post(`${base()}/events/${id}/cancel`).set(as(who)).send({});

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio del SUM' });
    uf40 = await newLot('40');
    uf41 = await newLot('41');
    users.adminA = await createUser(db, { role: 'community_admin', communityId: barrioA });
    users.guardA = await createUser(db, { role: 'guard', communityId: barrioA });
    tokens.adminA = await login(app, users.adminA);
    tokens.guardA = await login(app, users.guardA);
    await resident('ownerA', 'Sofía Salón', uf40);
    await resident('owner41', 'Tomás Vecino', uf41);
    const res = await api()
      .post(`${base()}/amenities`)
      .set(as('adminA'))
      .send({ name: 'SUM', opensAt: '10:00', closesAt: '23:30', maxHours: 6, maxUpcomingPerLot: 5 });
    expect(res.status).toBe(201);
    sum = res.body.id;
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('un evento dentro de la reserva queda en el SUM, y la reserva dice qué evento tiene', async () => {
    const booking = await book('ownerA', uf40, '19:00', '23:30');
    const res = await createEvent('ownerA', uf40, { bookingId: booking.id, title: 'Cumple de Sofía' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ bookingId: booking.id, place: 'SUM', bookingCancelled: false });

    const mine = (await api().get(`${base()}/bookings/mine`).set(as('ownerA')).expect(200)).body;
    expect(mine.find((b: { id: string }) => b.id === booking.id)).toMatchObject({ eventTitle: 'Cumple de Sofía' });
    const all = (await api().get(`${base()}/bookings`).set(as('adminA')).expect(200)).body;
    expect(all.find((b: { id: string }) => b.id === booking.id)).toMatchObject({ eventTitle: 'Cumple de Sofía' });
  });

  test('sin reserva, el evento es en la UF', async () => {
    const res = await createEvent('ownerA', uf40).expect(201);
    expect(res.body).toMatchObject({ bookingId: null, place: null });
  });

  test('el horario del evento tiene que quedar dentro de la reserva', async () => {
    const booking = await book('ownerA', uf40, '12:00', '15:00');
    const res = await createEvent('ownerA', uf40, { bookingId: booking.id, timeFrom: '14:00', timeUntil: '16:00' }).expect(
      409,
    );
    expect(res.body.message).toBe('El evento tiene que quedar dentro de la reserva del SUM, de 12:00 a 15:00.');
    await createEvent('ownerA', uf40, { bookingId: booking.id, timeFrom: '12:00', timeUntil: '15:00' }).expect(201);
  });

  test('una reserva admite un solo evento en pie; cancelado, se puede armar otro', async () => {
    const booking = await book('ownerA', uf40, '16:00', '18:00', addDays(day, 1));
    const first = await createEvent('ownerA', uf40, {
      bookingId: booking.id,
      date: addDays(day, 1),
      timeFrom: '16:00',
      timeUntil: '18:00',
    }).expect(201);
    const again = await createEvent('ownerA', uf40, {
      bookingId: booking.id,
      date: addDays(day, 1),
      timeFrom: '16:00',
      timeUntil: '17:00',
    }).expect(409);
    expect(again.body.message).toBe('Esa reserva ya tiene un evento.');
    await cancelEvent('ownerA', first.body.id).expect(201);
    await createEvent('ownerA', uf40, {
      bookingId: booking.id,
      date: addDays(day, 1),
      timeFrom: '16:00',
      timeUntil: '17:00',
    }).expect(201);
  });

  test('no se arma sobre la reserva de otra UF, ni sobre una cancelada o inexistente', async () => {
    const other = await book('owner41', uf41, '10:00', '12:00', addDays(day, 2));
    const foreign = await createEvent('ownerA', uf40, {
      bookingId: other.id,
      date: addDays(day, 2),
      timeFrom: '10:00',
      timeUntil: '12:00',
    }).expect(409);
    expect(foreign.body.message).toBe('Esa reserva no es de esta UF.');

    const mine = await book('ownerA', uf40, '13:00', '14:00', addDays(day, 2));
    await cancelBooking('ownerA', mine.id).expect(201);
    const cancelled = await createEvent('ownerA', uf40, {
      bookingId: mine.id,
      date: addDays(day, 2),
      timeFrom: '13:00',
      timeUntil: '14:00',
    }).expect(409);
    expect(cancelled.body.message).toBe('Esa reserva está cancelada.');

    await createEvent('ownerA', uf40, { bookingId: '00000000-0000-4000-8000-000000000000' }).expect(404);
    await createEvent('ownerA', uf40, { bookingId: 'no' }).expect(400);
  });

  test('el vecino no cancela una reserva con un evento en pie; la administración sí, y el evento lo avisa', async () => {
    const booking = await book('ownerA', uf40, '10:00', '13:00', addDays(day, 3));
    const event = await createEvent('ownerA', uf40, {
      bookingId: booking.id,
      title: 'Bautismo',
      date: addDays(day, 3),
      timeFrom: '10:00',
      timeUntil: '13:00',
    }).expect(201);
    const refused = await cancelBooking('ownerA', booking.id).expect(409);
    expect(refused.body.message).toBe('Esa reserva tiene el evento «Bautismo»: cancelá primero el evento.');

    await cancelBooking('adminA', booking.id, 'Se rompió el aire del SUM').expect(201);
    const list = (await api().get(`${base()}/lots/${uf40}/events`).set(as('ownerA')).expect(200)).body;
    expect(list.find((e: { id: string }) => e.id === event.body.id)).toMatchObject({
      place: 'SUM',
      bookingCancelled: true,
    });
  });

  test('el puesto ve que el evento es en el SUM, también al buscar a un invitado', async () => {
    // Armado a mano en la base para que esté en curso a cualquier hora en que corra la prueba.
    const [person] = await sql<{ id: string }>('select id from persons where user_id = $1', [users.ownerA.id]);
    const [booking] = await sql(
      `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, booked_by, booked_by_person_id,
                                     booked_by_name)
       values ($1, $2, $3, now() - interval '1 hour', now() + interval '1 hour', $4, $5, 'Sofía Salón') returning id`,
      [barrioA, sum, uf40, users.ownerA.id, person.id],
    );
    const [event] = await sql(
      `insert into events (community_id, lot_id, title, starts_at, ends_at, created_by_user_id, created_by_person_id,
                           created_by_name, booking_id)
       values ($1, $2, 'Asado en curso', now() - interval '1 hour', now() + interval '1 hour', $3, $4, 'Sofía Salón', $5)
       returning id`,
      [barrioA, uf40, users.ownerA.id, person.id, booking.id],
    );
    const guest = 'Invitada ' + unique('g');
    await sql(`insert into event_guests (community_id, event_id, full_name, created_by) values ($1, $2, $3, $4)`, [
      barrioA,
      event.id,
      guest,
      users.ownerA.id,
    ]);
    const guard = (await api().get(`${base()}/guard/events`).set(as('guardA')).expect(200)).body;
    expect(guard.find((e: { id: string }) => e.id === event.id)).toMatchObject({ place: 'SUM' });
    const found = (await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query: guest }).expect(200)).body;
    expect(found.eventGuests[0]).toMatchObject({ eventId: event.id, place: 'SUM' });
  });
});
