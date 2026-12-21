import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

type Body = Record<string, unknown>;
interface Booking {
  id: string;
  lotId: string;
  state: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  needsApproval: boolean;
  reviewReason: string | null;
  note: string | null;
  from: string;
  until: string;
}

/**
 * Reservas con aprobación previa y lista de espera. Un espacio puede pedir que la administración
 * apruebe cada reserva; mientras espera, ocupa el horario. Quien quiere un horario ocupado se
 * anota en la lista de espera y, si la reserva se cancela o se rechaza, el horario pasa solo al
 * primero de la lista.
 */
describe('reservas con aprobación y lista de espera', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let uf10: string;
  let uf11: string;
  let uf12: string;
  let salon: string;
  let quincho: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  let dayOffset = 3;
  const nextDay = () => addDays(localToday(), dayOffset++);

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
  const book = (who: string, amenityId: string, lotId: string, date: string, from = '10:00', until = '12:00') =>
    api().post(`${base()}/amenities/${amenityId}/bookings`).set(as(who)).send({ lotId, date, from, until });
  const booked = async (who: string, amenityId: string, lotId: string, date: string, from = '10:00', until = '12:00') => {
    const res = await book(who, amenityId, lotId, date, from, until);
    expect(res.status).toBe(201);
    return res.body as Booking;
  };
  const approve = (who: string, id: string) => api().post(`${base()}/bookings/${id}/approve`).set(as(who)).send({});
  const reject = (who: string, id: string, body: Body) =>
    api().post(`${base()}/bookings/${id}/reject`).set(as(who)).send(body);
  const cancel = (who: string, id: string, body: Body = {}) =>
    api().post(`${base()}/bookings/${id}/cancel`).set(as(who)).send(body);
  const mine = async (who: string) =>
    (await api().get(`${base()}/bookings/mine`).set(as(who)).expect(200)).body as Booking[];
  const join = (who: string, amenityId: string, lotId: string, date: string, from = '10:00', until = '12:00') =>
    api().post(`${base()}/amenities/${amenityId}/waitlist`).set(as(who)).send({ lotId, date, from, until });
  const myWaits = async (who: string) =>
    (await api().get(`${base()}/waitlist/mine`).set(as(who)).expect(200)).body as {
      id: string;
      state: 'waiting' | 'booked' | 'left';
      bookingId: string | null;
      position: number | null;
    }[];
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown> }>(
      'select detail from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Reservas' });
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    uf12 = await newLot('12');
    users.adminA = await createUser(db, { role: 'community_admin', communityId: barrioA });
    users.guardA = await createUser(db, { role: 'guard', communityId: barrioA });
    tokens.adminA = await login(app, users.adminA);
    tokens.guardA = await login(app, users.guardA);
    await resident('ownerA', 'Ana Diez', uf10);
    await resident('owner11', 'Beto Once', uf11);
    await resident('owner12', 'Carla Doce', uf12);
    const create = async (body: Body) => {
      const res = await api().post(`${base()}/amenities`).set(as('adminA')).send(body);
      expect(res.status).toBe(201);
      return res.body as { id: string; requiresApproval: boolean };
    };
    const s = await create({ name: 'Salón ' + unique('s'), opensAt: '09:00', closesAt: '23:00', requiresApproval: true, maxUpcomingPerLot: 10 });
    expect(s.requiresApproval).toBe(true);
    salon = s.id;
    const q = await create({ name: 'Quincho ' + unique('q'), opensAt: '09:00', closesAt: '23:00', maxUpcomingPerLot: 10 });
    expect(q.requiresApproval).toBe(false);
    quincho = q.id;
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('aprobación previa', () => {
    test('en un espacio sin aprobación, la reserva queda confirmada', async () => {
      const b = await booked('ownerA', quincho, uf10, nextDay());
      expect(b).toMatchObject({ state: 'confirmed', needsApproval: false });
    });

    test('en un espacio con aprobación, queda pendiente y ocupa el horario', async () => {
      const date = nextDay();
      const b = await booked('ownerA', salon, uf10, date);
      expect(b).toMatchObject({ state: 'pending', needsApproval: true });
      const other = await book('owner11', salon, uf11, date).expect(409);
      expect(other.body.message).toBe('Ese horario ya está reservado.');
    });

    test('la administración la aprueba una sola vez y queda en la auditoría', async () => {
      const b = await booked('ownerA', salon, uf10, nextDay());
      const res = await approve('adminA', b.id).expect(201);
      expect(res.body).toMatchObject({ state: 'confirmed', needsApproval: true });
      expect((await auditOf('booking.approve')).at(-1)?.detail).toMatchObject({ bookingId: b.id });
      const again = await approve('adminA', b.id).expect(409);
      expect(again.body.message).toBe('Esa reserva ya se revisó.');
      await reject('adminA', b.id, { reason: 'No' }).expect(409);
    });

    test('la rechaza con motivo: el vecino lo ve y el horario se libera', async () => {
      const date = nextDay();
      const b = await booked('ownerA', salon, uf10, date);
      await reject('adminA', b.id, {}).expect(400);
      const res = await reject('adminA', b.id, { reason: 'Ese día se pinta el salón' }).expect(201);
      expect(res.body).toMatchObject({ state: 'rejected', reviewReason: 'Ese día se pinta el salón' });
      expect((await mine('ownerA')).find((x) => x.id === b.id)).toMatchObject({ state: 'rejected' });
      await booked('owner11', salon, uf11, date);
    });

    test('solo la administración revisa; no se revisa una que no pide aprobación ni una cancelada', async () => {
      const b = await booked('ownerA', salon, uf10, nextDay());
      await approve('ownerA', b.id).expect(403);
      await reject('guardA', b.id, { reason: 'No' }).expect(403);
      const plain = await booked('ownerA', quincho, uf10, nextDay());
      expect((await approve('adminA', plain.id).expect(409)).body.message).toBe('Esa reserva no pide aprobación.');
      await cancel('ownerA', b.id).expect(201);
      expect((await approve('adminA', b.id).expect(409)).body.message).toBe('Esa reserva está cancelada.');
    });

    test('no se arma un evento sobre una reserva que todavía espera la aprobación', async () => {
      const date = nextDay();
      const b = await booked('ownerA', salon, uf10, date, '18:00', '22:00');
      const res = await api()
        .post(`${base()}/lots/${uf10}/events`)
        .set(as('ownerA'))
        .send({ title: 'Cumple', date, timeFrom: '19:00', timeUntil: '21:00', bookingId: b.id })
        .expect(409);
      expect(res.body.message).toBe('Esa reserva todavía espera la aprobación de la administración.');
    });

    test('el puesto no ve las reservas pendientes', async () => {
      // A mano en la base, para que sea de hoy a cualquier hora en que corra la prueba.
      const [person] = await sql<{ id: string }>('select id from persons where user_id = $1', [users.ownerA.id]);
      const insert = (needsApproval: boolean, hours: number) =>
        sql(
          `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, booked_by,
                                         booked_by_person_id, booked_by_name, needs_approval)
           values ($1, $2, $3, now() + make_interval(mins => $6), now() + make_interval(mins => $6 + 5), $4, $5,
                   'Ana Diez', $7) returning id`,
          [barrioA, salon, uf10, users.ownerA.id, person.id, hours, needsApproval],
        );
      const [pending] = await insert(true, 1);
      const [confirmed] = await insert(true, 10);
      await approve('adminA', confirmed.id).expect(201);
      const guard = (await api().get(`${base()}/guard/bookings`).set(as('guardA')).expect(200)).body as { id: string }[];
      expect(guard.map((g) => g.id)).toContain(confirmed.id);
      expect(guard.map((g) => g.id)).not.toContain(pending.id);
    });
  });

  describe('lista de espera', () => {
    test('se anota solo a un horario ocupado, una vez, y ve en qué lugar está', async () => {
      const date = nextDay();
      await join('owner11', quincho, uf11, date).expect(409);
      await booked('ownerA', quincho, uf10, date);
      const first = await join('owner11', quincho, uf11, date, '11:00', '12:00').expect(201);
      expect(first.body).toMatchObject({ state: 'waiting', position: 1 });
      const again = await join('owner11', quincho, uf11, date, '11:00', '12:00').expect(409);
      expect(again.body.message).toBe('Ya estás en la lista de espera de ese horario.');
      const second = await join('owner12', quincho, uf12, date, '10:00', '11:00').expect(201);
      expect(second.body).toMatchObject({ position: 2 });
      const free = await join('owner11', quincho, uf11, date, '14:00', '15:00').expect(409);
      expect(free.body.message).toBe('Ese horario está libre: reservalo directamente.');
    });

    test('al cancelarse la reserva, el horario pasa solo al primero de la lista', async () => {
      const date = nextDay();
      const taken = await booked('ownerA', quincho, uf10, date);
      const wait = (await join('owner11', quincho, uf11, date, '10:00', '11:30').expect(201)).body;
      await cancel('ownerA', taken.id).expect(201);
      const got = (await mine('owner11')).find((b) => b.lotId === uf11 && b.from === '10:00' && b.until === '11:30');
      expect(got).toMatchObject({ state: 'confirmed', note: 'De la lista de espera' });
      expect((await myWaits('owner11')).find((w) => w.id === wait.id)).toMatchObject({
        state: 'booked',
        bookingId: got!.id,
      });
      expect((await auditOf('booking.from_waitlist')).at(-1)?.detail).toMatchObject({ bookingId: got!.id });
    });

    test('si el primero no entra, pasa al siguiente; con aprobación, el horario le llega pendiente', async () => {
      const date = nextDay();
      const taken = await booked('ownerA', salon, uf10, date, '10:00', '12:00');
      // Beto pide uno que se sigue pisando con otra reserva; Carla, uno que queda libre.
      await join('owner11', salon, uf11, date, '11:00', '13:00').expect(201);
      await booked('owner12', salon, uf12, date, '12:00', '13:00');
      const carla = (await join('owner12', salon, uf12, date, '10:00', '11:00').expect(201)).body;
      await reject('adminA', taken.id, { reason: 'Mantenimiento' }).expect(201);
      const waits = await myWaits('owner12');
      const got = waits.find((w) => w.id === carla.id)!;
      expect(got.state).toBe('booked');
      expect((await mine('owner12')).find((b) => b.id === got.bookingId)).toMatchObject({ state: 'pending' });
      expect((await myWaits('owner11')).at(-1)).toMatchObject({ state: 'waiting', position: 1 });
    });

    test('quien sale de la lista no recibe el horario', async () => {
      const date = nextDay();
      const taken = await booked('ownerA', quincho, uf10, date);
      const wait = (await join('owner11', quincho, uf11, date).expect(201)).body;
      await api().post(`${base()}/waitlist/${wait.id}/leave`).set(as('owner12')).send({}).expect(403);
      await api().post(`${base()}/waitlist/${wait.id}/leave`).set(as('owner11')).send({}).expect(201);
      await api().post(`${base()}/waitlist/${wait.id}/leave`).set(as('owner11')).send({}).expect(409);
      await cancel('ownerA', taken.id).expect(201);
      expect((await myWaits('owner11')).find((w) => w.id === wait.id)).toMatchObject({ state: 'left', bookingId: null });
    });

    test('la administración ve quiénes esperan', async () => {
      const list = (await api().get(`${base()}/waitlist`).set(as('adminA')).expect(200)).body as {
        lotCode: string;
        joinedByName: string;
      }[];
      expect(list.length).toBeGreaterThan(0);
      expect(list[0]).toHaveProperty('joinedByName');
      await api().get(`${base()}/waitlist`).set(as('ownerA')).expect(403);
    });
  });
});
