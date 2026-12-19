import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, ownerPool } from './helpers';

/**
 * Reservas de espacios comunes: la administración da de alta el SUM, las canchas o la parrilla con
 * su horario y sus límites; un residente vigente reserva para su UF un horario libre, y la reserva
 * se cancela (el vecino antes de que empiece, la administración con motivo). Dos reservas del mismo
 * espacio nunca se pisan.
 */
describe('reservas de espacios comunes', () => {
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

  /** Día de Argentina dentro de `days` días, como AAAA-MM-DD. */
  const day = (days: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
      new Date(Date.now() + days * 86_400_000),
    );

  type Body = Record<string, unknown>;
  type View = Body & { id: string };
  const SUM = { name: 'SUM', description: 'Salón con parrilla', opensAt: '08:00', closesAt: '23:30' };
  const createAmenity = (who: string, body: Body, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/amenities`)
      .set(as(who))
      .send(body);
  const amenity = async (body: Body = {}) => {
    const res = await createAmenity('adminA', { ...SUM, name: `SUM ${randomUUID().slice(0, 6)}`, ...body });
    expect(res.status).toBe(201);
    return res.body as View;
  };
  const book = (who: string, amenityId: string, body: Body) =>
    api().post(`${base()}/amenities/${amenityId}/bookings`).set(as(who)).send(body);
  const booked = async (who: string, amenityId: string, body: Body) => {
    const res = await book(who, amenityId, body);
    expect(res.status).toBe(201);
    return res.body as View;
  };
  const cancel = (who: string, bookingId: string, body: Body = {}) =>
    api().post(`${base()}/bookings/${bookingId}/cancel`).set(as(who)).send(body);
  const dayOf = async (who: string, amenityId: string, date: string) =>
    (await api().get(`${base()}/amenities/${amenityId}/day?date=${date}`).set(as(who)).expect(200)).body as {
      bookings: View[];
    };
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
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
    barrioA = await createCommunity(db, { name: 'Barrio de las Reservas' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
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

  describe('la administración arma los espacios', () => {
    test('da de alta un espacio con su horario y sus límites, y queda auditado', async () => {
      const res = await createAmenity('adminA', {
        name: '  Cancha de tenis ',
        description: 'Polvo de ladrillo',
        opensAt: '07:00',
        closesAt: '22:00',
        maxHours: 2,
        advanceDays: 7,
        maxUpcomingPerLot: 1,
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        name: 'Cancha de tenis',
        description: 'Polvo de ladrillo',
        opensAt: '07:00',
        closesAt: '22:00',
        maxHours: 2,
        advanceDays: 7,
        maxUpcomingPerLot: 1,
        retiredAt: null,
      });
      const audit = (await auditOf('amenity.create')).find((a) => a.detail.amenityId === res.body.id);
      expect(audit).toMatchObject({ actor_user_id: users.adminA.id });
    });

    test('sin decir los límites, rigen los de fábrica', async () => {
      expect(await amenity()).toMatchObject({ maxHours: 4, advanceDays: 30, maxUpcomingPerLot: 2 });
    });

    test('no puede haber dos espacios en servicio con el mismo nombre', async () => {
      const first = await amenity({ name: 'Parrilla 1' });
      const res = await createAmenity('adminA', { ...SUM, name: 'parrilla 1' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ya hay un espacio con ese nombre.');
      await api().post(`${base()}/amenities/${first.id}/retire`).set(as('adminA')).expect(201);
      await createAmenity('adminA', { ...SUM, name: 'Parrilla 1' }).expect(201);
    });

    test.each([
      [{ closesAt: '08:00' }, 'El cierre tiene que ser después de la apertura.'],
      [{ opensAt: '8 hs' }, 'Hora con formato HH:MM'],
      [{ maxHours: 0 }, null],
      [{ advanceDays: 91 }, null],
      [{ name: ' ' }, 'Escribí el nombre del espacio.'],
    ])('rechaza datos inválidos: %j', async (change, message) => {
      const res = await createAmenity('adminA', { ...SUM, name: 'Inválido', ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('cambia el horario y los límites, y queda auditado', async () => {
      const space = await amenity();
      const res = await api()
        .post(`${base()}/amenities/${space.id}`)
        .set(as('staffA'))
        .send({
          description: null,
          opensAt: '09:00',
          closesAt: '20:00',
          maxHours: 3,
          advanceDays: 15,
          maxUpcomingPerLot: 3,
        });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ description: null, opensAt: '09:00', closesAt: '20:00', maxHours: 3 });
      expect((await auditOf('amenity.update')).some((a) => a.detail.amenityId === space.id)).toBe(true);
    });

    test('da de baja y vuelve a poner en servicio; dado de baja no se ofrece a los vecinos', async () => {
      const space = await amenity();
      await api().post(`${base()}/amenities/${space.id}/retire`).set(as('adminA')).expect(201);
      const forResidents = (await api().get(`${base()}/amenities`).set(as('ownerA')).expect(200)).body as View[];
      expect(forResidents.map((a) => a.id)).not.toContain(space.id);
      const forAdmin = (await api().get(`${base()}/amenities`).set(as('adminA')).expect(200)).body as View[];
      expect(forAdmin.find((a) => a.id === space.id)).toMatchObject({ retiredAt: expect.any(String) });
      const res = await book('ownerA', space.id, { lotId: uf10, date: day(1), from: '10:00', until: '11:00' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese espacio está dado de baja.');
      await api().post(`${base()}/amenities/${space.id}/reactivate`).set(as('adminA')).expect(201);
      await book('ownerA', space.id, { lotId: uf10, date: day(1), from: '10:00', until: '11:00' }).expect(201);
    });

    test.each(['ownerA', 'guardA'])('%s no arma espacios', async (who) => {
      await createAmenity(who, { ...SUM, name: 'No' }).expect(403);
    });

    test('la administración de otro barrio no arma espacios en este', async () => {
      await createAmenity('adminB', { ...SUM, name: 'Ajeno' }, barrioA).expect(403);
    });
  });

  describe('el vecino reserva', () => {
    test('un residente reserva un horario libre para su UF y queda auditado', async () => {
      const space = await amenity();
      const res = await book('cohabA', space.id, {
        lotId: uf10,
        date: day(2),
        from: '20:00',
        until: '23:30',
        note: ' Cumpleaños ',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        amenityId: space.id,
        amenityName: space.name,
        lotId: uf10,
        lotCode: '10',
        date: day(2),
        from: '20:00',
        until: '23:30',
        note: 'Cumpleaños',
        bookedByName: 'Coni Conviviente',
        cancelledAt: null,
      });
      const audit = (await auditOf('booking.create')).find((a) => a.detail.bookingId === res.body.id);
      expect(audit).toMatchObject({ actor_user_id: users.cohabA.id, detail: { amenityId: space.id, lotId: uf10 } });
    });

    test('dos reservas del mismo espacio no se pisan, pero sí pueden ir una detrás de otra', async () => {
      const space = await amenity();
      await booked('ownerA', space.id, { lotId: uf10, date: day(3), from: '10:00', until: '12:00' });
      const overlap = await book('owner11', space.id, { lotId: uf11, date: day(3), from: '11:30', until: '13:00' });
      expect(overlap.status).toBe(409);
      expect(overlap.body.message).toBe('Ese horario ya está reservado.');
      await book('owner11', space.id, { lotId: uf11, date: day(3), from: '12:00', until: '13:00' }).expect(201);
      await book('owner11', space.id, { lotId: uf11, date: day(3), from: '09:00', until: '10:00' }).expect(201);
    });

    test('dos pedidos a la vez por el mismo horario: uno sale y el otro no', async () => {
      const space = await amenity({ maxUpcomingPerLot: 5 });
      const body = { date: day(4), from: '15:00', until: '17:00' };
      const results = await Promise.all([
        book('ownerA', space.id, { ...body, lotId: uf10 }),
        book('owner11', space.id, { ...body, lotId: uf11 }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    test('la base no deja grabar dos reservas vigentes que se pisan, aunque alguien saltee la API', async () => {
      const space = await amenity();
      const first = await booked('ownerA', space.id, { lotId: uf10, date: day(5), from: '18:00', until: '20:00' });
      const [person] = await sql(barrioA, "select id from persons where full_name = 'Omar Once'");
      const insert = () =>
        sql(
          barrioA,
          `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, booked_by,
                                         booked_by_person_id, booked_by_name)
           select $1, $2, $3, starts_at + interval '1 hour', ends_at + interval '1 hour', $4, $5, 'Omar Once'
             from amenity_bookings where id = $6`,
          [barrioA, space.id, uf11, users.owner11.id, person.id, first.id],
        );
      await expect(insert()).rejects.toThrow(/amenity_bookings_no_overlap/);
      await cancel('ownerA', first.id).expect(201);
      await expect(insert()).resolves.toBeDefined();
    });

    test('lo cancelado libera el horario', async () => {
      const space = await amenity();
      const first = await booked('ownerA', space.id, { lotId: uf10, date: day(5), from: '10:00', until: '12:00' });
      await cancel('ownerA', first.id).expect(201);
      await book('owner11', space.id, { lotId: uf11, date: day(5), from: '10:00', until: '12:00' }).expect(201);
    });

    test.each([
      [{ from: '07:30', until: '09:00' }, 'se puede reservar de 08:00 a 23:30.'],
      [{ from: '22:00', until: '23:45' }, 'Elegí horarios en punto o y media.'],
      [{ from: '10:00', until: '15:00' }, 'Se puede reservar hasta 4 horas seguidas.'],
      [{ from: '12:00', until: '11:00' }, 'La hora de fin tiene que ser después de la de inicio.'],
    ])('respeta el horario y el largo del espacio: %j', async (change, message) => {
      const space = await amenity();
      const res = await book('ownerA', space.id, { lotId: uf10, date: day(6), ...change });
      expect([400, 409]).toContain(res.status);
      expect(JSON.stringify(res.body)).toContain(message);
    });

    test('la reserva termina dentro del horario del espacio', async () => {
      const space = await amenity({ closesAt: '22:00' });
      const res = await book('ownerA', space.id, { lotId: uf10, date: day(6), from: '21:00', until: '22:30' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`${space.name} se puede reservar de 08:00 a 22:00.`);
    });

    test('un horario que ya pasó no se reserva', async () => {
      const space = await amenity();
      const res = await book('ownerA', space.id, { lotId: uf10, date: day(-1), from: '10:00', until: '11:00' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese horario ya pasó.');
    });

    test('no se reserva más allá de los días de anticipación del espacio', async () => {
      const space = await amenity({ advanceDays: 10 });
      await book('ownerA', space.id, { lotId: uf10, date: day(10), from: '10:00', until: '11:00' }).expect(201);
      const res = await book('ownerA', space.id, { lotId: uf10, date: day(11), from: '10:00', until: '11:00' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Se puede reservar hasta con 10 días de anticipación.');
    });

    test('una UF tiene un tope de reservas por venir en cada espacio', async () => {
      const space = await amenity({ maxUpcomingPerLot: 2 });
      const first = await booked('ownerA', space.id, { lotId: uf10, date: day(7), from: '10:00', until: '11:00' });
      await booked('cohabA', space.id, { lotId: uf10, date: day(8), from: '10:00', until: '11:00' });
      const third = await book('ownerA', space.id, { lotId: uf10, date: day(9), from: '10:00', until: '11:00' });
      expect(third.status).toBe(409);
      expect(third.body.message).toBe(`La UF ya tiene 2 reservas por venir en ${space.name}.`);
      await cancel('ownerA', first.id).expect(201);
      await book('ownerA', space.id, { lotId: uf10, date: day(9), from: '10:00', until: '11:00' }).expect(201);
    });

    test('solo reserva un residente vigente de esa UF', async () => {
      const space = await amenity();
      const other = await book('owner11', space.id, { lotId: uf10, date: day(2), from: '10:00', until: '11:00' });
      expect(other.status).toBe(403);
      expect(other.body.message).toBe('Solo reserva un residente vigente de esa UF.');
      await book('landlord', space.id, { lotId: ufAlquilada, date: day(2), from: '12:00', until: '13:00' }).expect(403);
      await book('tenant', space.id, { lotId: ufAlquilada, date: day(2), from: '12:00', until: '13:00' }).expect(201);
    });

    test.each(['adminA', 'guardA'])('%s no reserva como vecino', async (who) => {
      const space = await amenity();
      await book(who, space.id, { lotId: uf10, date: day(2), from: '10:00', until: '11:00' }).expect(403);
    });

    test('un espacio que no existe en el barrio da 404', async () => {
      const res = await book('ownerA', randomUUID(), { lotId: uf10, date: day(2), from: '10:00', until: '11:00' });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El espacio no existe en este barrio.');
    });
  });

  describe('lo que se ve de un día', () => {
    test('el vecino ve lo ocupado sin saber de quién, salvo lo suyo', async () => {
      const space = await amenity();
      const mine = await booked('ownerA', space.id, { lotId: uf10, date: day(12), from: '10:00', until: '12:00' });
      const theirs = await booked('owner11', space.id, { lotId: uf11, date: day(12), from: '18:00', until: '20:00' });
      const cancelled = await booked('owner11', space.id, {
        lotId: uf11,
        date: day(12),
        from: '14:00',
        until: '15:00',
      });
      await cancel('owner11', cancelled.id).expect(201);
      const { bookings } = await dayOf('cohabA', space.id, day(12));
      expect(bookings).toEqual([
        { id: mine.id, from: '10:00', until: '12:00', mine: true, lotCode: '10', bookedByName: 'Olga Titular' },
        { id: theirs.id, from: '18:00', until: '20:00', mine: false, lotCode: null, bookedByName: null },
      ]);
      const admin = await dayOf('adminA', space.id, day(12));
      expect(admin.bookings[1]).toMatchObject({ lotCode: '11', bookedByName: 'Omar Once' });
    });

    test('el vecino ve sus reservas por venir y las de los últimos 30 días, también las canceladas', async () => {
      const space = await amenity();
      const next = await booked('owner11', space.id, { lotId: uf11, date: day(13), from: '10:00', until: '11:00' });
      const dropped = await booked('owner11', space.id, { lotId: uf11, date: day(14), from: '10:00', until: '11:00' });
      await cancel('owner11', dropped.id, { reason: 'Llueve' }).expect(201);
      await booked('ownerA', space.id, { lotId: uf10, date: day(13), from: '12:00', until: '13:00' });
      const list = (await api().get(`${base()}/bookings/mine`).set(as('owner11')).expect(200)).body as View[];
      const ids = list.map((b) => b.id);
      expect(ids).toEqual(expect.arrayContaining([next.id, dropped.id]));
      expect(list.every((b) => b.lotCode === '11')).toBe(true);
      expect(list.find((b) => b.id === dropped.id)).toMatchObject({
        cancelReason: 'Llueve',
        cancelledByName: 'Omar Once',
      });
    });

    test('la administración ve todas las reservas del barrio', async () => {
      const space = await amenity();
      const one = await booked('ownerA', space.id, { lotId: uf10, date: day(15), from: '10:00', until: '11:00' });
      const list = (await api().get(`${base()}/bookings`).set(as('staffA')).expect(200)).body as View[];
      expect(list.find((b) => b.id === one.id)).toMatchObject({
        amenityName: space.name,
        bookedByName: 'Olga Titular',
      });
      await api().get(`${base()}/bookings`).set(as('ownerA')).expect(403);
    });
  });

  describe('cancelar', () => {
    test('cualquier residente de la UF cancela antes de que empiece, y queda auditado', async () => {
      const space = await amenity();
      const booking = await booked('ownerA', space.id, { lotId: uf10, date: day(16), from: '10:00', until: '11:00' });
      const res = await cancel('cohabA', booking.id, { reason: ' Se suspendió ' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ cancelReason: 'Se suspendió', cancelledByName: 'Coni Conviviente' });
      expect(res.body.cancelledAt).toEqual(expect.any(String));
      expect((await auditOf('booking.cancel')).some((a) => a.detail.bookingId === booking.id)).toBe(true);
    });

    test('otra UF no cancela lo que no es suyo', async () => {
      const space = await amenity();
      const booking = await booked('ownerA', space.id, { lotId: uf10, date: day(16), from: '12:00', until: '13:00' });
      const res = await cancel('owner11', booking.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo la cancela un residente vigente de esa UF o la administración.');
    });

    test('la administración cancela con motivo, para avisarle al vecino', async () => {
      const space = await amenity();
      const booking = await booked('ownerA', space.id, { lotId: uf10, date: day(17), from: '10:00', until: '11:00' });
      const empty = await cancel('adminA', booking.id);
      expect(empty.status).toBe(400);
      expect(JSON.stringify(empty.body)).toContain('Escribí el motivo para avisarle al vecino.');
      const res = await cancel('adminA', booking.id, { reason: 'Mantenimiento del salón' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ cancelReason: 'Mantenimiento del salón', cancelledByName: 'Usuario de Prueba' });
    });

    test('una reserva se cancela una sola vez', async () => {
      const space = await amenity();
      const booking = await booked('ownerA', space.id, { lotId: uf10, date: day(18), from: '10:00', until: '11:00' });
      await cancel('ownerA', booking.id).expect(201);
      const again = await cancel('ownerA', booking.id);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa reserva ya estaba cancelada.');
    });

    test('ya empezada, el vecino no la cancela; la administración sí', async () => {
      const space = await amenity();
      const booking = await booked('ownerA', space.id, { lotId: uf10, date: day(19), from: '10:00', until: '11:00' });
      // La app no puede mover una reserva: la prueba corre el inicio como dueño del esquema.
      await moveStart(booking.id);
      const res = await cancel('ownerA', booking.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('La reserva ya empezó: pedile a la administración que la cancele.');
      await cancel('adminA', booking.id, { reason: 'Se cortó la luz' }).expect(201);
    });

    test('una reserva que no existe en el barrio da 404', async () => {
      const res = await cancel('ownerA', randomUUID());
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('La reserva no existe en este barrio.');
    });

    test('la app no cambia el horario ni el espacio de una reserva', async () => {
      const space = await amenity();
      const booking = await booked('ownerA', space.id, { lotId: uf10, date: day(20), from: '10:00', until: '11:00' });
      await expect(
        sql(barrioA, "update amenity_bookings set ends_at = ends_at + interval '1 hour' where id = $1", [booking.id]),
      ).rejects.toThrow(/permission denied/);
      await expect(sql(barrioA, 'delete from amenity_bookings where id = $1', [booking.id])).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  /** Corre el inicio de una reserva a hace 10 minutos, como dueño del esquema con el barrio en contexto. */
  async function moveStart(bookingId: string) {
    const owner = ownerPool();
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.community_id', $1, true)", [barrioA]);
      const moved = await client.query(
        "update amenity_bookings set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1",
        [bookingId],
      );
      expect(moved.rowCount).toBe(1);
      await client.query('commit');
    } finally {
      client.release();
      await owner.end();
    }
  }
});
