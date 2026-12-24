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
 * Reservas con cargo: un espacio puede tener un precio por reserva, que pasa solo a la cuenta de
 * expensas de la UF cuando la reserva queda confirmada (al reservar, o al aprobarla si pide
 * aprobación). Si después se cancela o se rechaza, el cargo se anula con un movimiento que apunta
 * al original. La reserva guarda el precio del momento.
 */
describe('reservas con cargo a las expensas', () => {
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
  const name = async (amenityId: string) =>
    (await sql<{ name: string }>('select name from amenities where id = $1', [amenityId]))[0].name;
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown> }>(
      'select detail from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Reservas Pagas' });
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
    const s = await create({ name: 'Salón ' + unique('s'), opensAt: '09:00', closesAt: '23:00', requiresApproval: true, maxUpcomingPerLot: 10, price: 15000 });
    salon = s.id;
    const q = await create({ name: 'Quincho ' + unique('q'), opensAt: '09:00', closesAt: '23:00', maxUpcomingPerLot: 10, price: 8500.5 });
    expect(q).toMatchObject({ price: 8500.5 });
    quincho = q.id;
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  const charges = (bookingId: string) =>
    sql<{ kind: string; amount: string; concept: string; reverses_id: string | null; reason: string | null }>(
      `select e.kind, e.amount, e.concept, e.reverses_id, e.reason from ledger_entries e
        where e.booking_id = $1 or e.reverses_id in (select id from ledger_entries where booking_id = $1)
        order by e.created_at, e.kind`,
      [bookingId],
    );
  const balance = async (lotId: string) =>
    (await api().get(`${base()}/fees/lots/${lotId}`).set(as('adminA')).expect(200)).body.balance as number;

  test('una reserva confirmada carga el precio a la cuenta de la UF, con el día y el horario', async () => {
    const before = await balance(uf10);
    const date = nextDay();
    const b = await booked('ownerA', quincho, uf10, date, '20:00', '23:00');
    expect(b).toMatchObject({ state: 'confirmed', price: 8500.5 });
    const [charge] = await charges(b.id);
    expect(charge).toMatchObject({ kind: 'booking', amount: '8500.50' });
    expect(charge.concept).toBe(`Reserva: ${(await name(quincho))}, ${date.split('-').reverse().join('/')} de 20:00 a 23:00`);
    expect(await balance(uf10)).toBeCloseTo(before + 8500.5);
    const [audit] = (await auditOf('fee.booking')).filter((a) => a.detail.bookingId === b.id);
    expect(audit.detail).toMatchObject({ lotId: uf10, amount: 8500.5 });
  });

  test('cancelarla anula el cargo, una sola vez', async () => {
    const before = await balance(uf11);
    const b = await booked('owner11', quincho, uf11, nextDay());
    await cancel('owner11', b.id).expect(201);
    const list = await charges(b.id);
    expect(list.map((c) => c.kind)).toEqual(['booking', 'reversal']);
    expect(Number(list[1].amount)).toBe(-8500.5);
    expect(list[1].reason).toBe('Se canceló la reserva.');
    expect(await balance(uf11)).toBeCloseTo(before);
  });

  test('si pide aprobación, se carga al aprobarla; rechazada no se carga nada', async () => {
    const pending = await booked('ownerA', salon, uf10, nextDay());
    expect(pending.state).toBe('pending');
    expect(await charges(pending.id)).toEqual([]);
    await approve('adminA', pending.id).expect(201);
    expect((await charges(pending.id)).map((c) => [c.kind, c.amount])).toEqual([['booking', '15000.00']]);

    const other = await booked('owner12', salon, uf12, nextDay());
    await reject('adminA', other.id, { reason: 'Hay mantenimiento' }).expect(201);
    expect(await charges(other.id)).toEqual([]);

    // Aprobada y después cancelada por la administración: el cargo se anula con su motivo.
    await cancel('adminA', pending.id, { reason: 'Se inundó el salón' }).expect(201);
    const after = await charges(pending.id);
    expect(after.map((c) => c.kind)).toEqual(['booking', 'reversal']);
    expect(after[1].reason).toBe('Se canceló la reserva: Se inundó el salón');
  });

  test('la reserva guarda el precio del momento: cambiarlo después no la toca', async () => {
    const b = await booked('owner12', quincho, uf12, nextDay());
    await api()
      .post(`${base()}/amenities/${quincho}`)
      .set(as('adminA'))
      .send({ opensAt: '09:00', closesAt: '23:00', maxUpcomingPerLot: 10, price: 9999 })
      .expect(201);
    const seen = (await mine('owner12')).find((x) => x.id === b.id) as Booking & { price: number };
    expect(seen.price).toBe(8500.5);
    await api()
      .post(`${base()}/amenities/${quincho}`)
      .set(as('adminA'))
      .send({ opensAt: '09:00', closesAt: '23:00', maxUpcomingPerLot: 10, price: 8500.5 })
      .expect(201);
  });

  test('el horario que pasa de la lista de espera también se carga', async () => {
    const date = nextDay();
    const first = await booked('ownerA', quincho, uf10, date);
    await join('owner11', quincho, uf11, date).expect(201);
    await cancel('ownerA', first.id).expect(201);
    const [wait] = (await myWaits('owner11')).filter((w) => w.state === 'booked');
    expect((await charges(wait.bookingId!)).map((c) => c.kind)).toEqual(['booking']);
  });

  test('un espacio sin precio no carga nada, y el precio no puede ser negativo', async () => {
    const res = await api()
      .post(`${base()}/amenities`)
      .set(as('adminA'))
      .send({ name: 'Plaza ' + unique('p'), opensAt: '09:00', closesAt: '20:00' })
      .expect(201);
    expect(res.body.price).toBeNull();
    const b = await booked('owner12', res.body.id, uf12, nextDay());
    expect(b).toMatchObject({ price: null });
    expect(await charges(b.id)).toEqual([]);
    const bad = await api()
      .post(`${base()}/amenities`)
      .set(as('adminA'))
      .send({ name: 'Cancha ' + unique('c'), opensAt: '09:00', closesAt: '20:00', price: -5 });
    expect(bad.status).toBe(400);
  });

  test('el cargo de una reserva no se anula a mano desde Expensas: se cancela la reserva', async () => {
    const b = await booked('ownerA', quincho, uf10, nextDay());
    const [{ id }] = await sql('select id from ledger_entries where booking_id = $1', [b.id]);
    const res = await api()
      .post(`${base()}/fees/entries/${id}/reverse`)
      .set(as('adminA'))
      .send({ reason: 'Me equivoqué' });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('El cargo de una reserva se anula cancelando la reserva.');
  });

  describe('cancelar tarde', () => {
    let parrilla: string;
    const tomorrow = () => addDays(localToday(), 1);
    beforeAll(async () => {
      const res = await api()
        .post(`${base()}/amenities`)
        .set(as('adminA'))
        .send({ name: 'Parrilla ' + unique('p'), opensAt: '09:00', closesAt: '23:00', maxUpcomingPerLot: 10, price: 6000, freeCancelHours: 72 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ price: 6000, freeCancelHours: 72 });
      parrilla = res.body.id;
    });

    test('la reserva copia el plazo y dice hasta cuándo se cancela sin cargo', async () => {
      const date = addDays(localToday(), 6);
      const b = (await booked('ownerA', parrilla, uf10, date, '12:00', '14:00')) as Booking & Body;
      expect(b.freeCancelHours).toBe(72);
      expect(new Date(b.freeCancelUntil as string).getTime()).toBe(new Date(b.startsAt as string).getTime() - 72 * 3600_000);
      expect(b.lateCancel).toBe(false);
      // Con tiempo: el cargo se anula como siempre.
      await cancel('ownerA', b.id).expect(201);
      expect((await charges(b.id)).map((c) => c.kind)).toEqual(['booking', 'reversal']);
    });

    test('el vecino que cancela dentro del plazo paga igual: el cargo queda y se audita', async () => {
      const b = (await booked('owner11', parrilla, uf11, tomorrow(), '18:00', '20:00')) as Booking & Body;
      expect(b.lateCancel).toBe(true);
      const res = await cancel('owner11', b.id).expect(201);
      expect(res.body).toMatchObject({ state: 'cancelled', lateCancel: true });
      expect((await charges(b.id)).map((c) => c.kind)).toEqual(['booking']);
      const [audit] = (await auditOf('booking.cancel')).filter((a) => a.detail.bookingId === b.id);
      expect(audit.detail).toMatchObject({ keptCharge: true });
    });

    test('si cancela la administración, el cargo se anula aunque sea tarde', async () => {
      const b = await booked('owner12', parrilla, uf12, tomorrow(), '20:00', '22:00');
      await cancel('adminA', b.id, { reason: 'Corte de luz' }).expect(201);
      expect((await charges(b.id)).map((c) => c.kind)).toEqual(['booking', 'reversal']);
      const [audit] = (await auditOf('booking.cancel')).filter((a) => a.detail.bookingId === b.id);
      expect(audit.detail).toMatchObject({ keptCharge: false });
    });

    test('con un porcentaje elegido, cancelar tarde cobra solo esa parte: el resto se devuelve', async () => {
      const res = await api()
        .post(`${base()}/amenities`)
        .set(as('adminA'))
        .send({
          name: 'Pileta ' + unique('p'),
          opensAt: '09:00',
          closesAt: '23:00',
          maxUpcomingPerLot: 10,
          price: 9000,
          freeCancelHours: 48,
          lateCancelPercent: 30,
        });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ freeCancelHours: 48, lateCancelPercent: 30 });
      const b = (await booked('owner12', res.body.id, uf12, tomorrow(), '10:00', '12:00')) as Booking & Body;
      expect(b).toMatchObject({ lateCancel: true, lateCancelPercent: 30 });
      const before = await balance(uf12);
      await cancel('owner12', b.id).expect(201);
      const rows = await charges(b.id);
      expect(rows.map((c) => [c.kind, Number(c.amount)])).toEqual([
        ['booking', 9000],
        ['reversal', -6300],
      ]);
      expect(rows[1].reason).toBe('Canceló tarde: se cobra el 30 % de la reserva.');
      expect(await balance(uf12)).toBe(before - 6300);
      const [audit] = (await auditOf('booking.cancel')).filter((a) => a.detail.bookingId === b.id);
      expect(audit.detail).toMatchObject({ keptCharge: true, keptPercent: 30 });
      // En Expensas el cargo figura anulado en parte, no entero.
      const account = (await api().get(`${base()}/fees/lots/${uf12}`).set(as('adminA')).expect(200)).body;
      const charge = account.entries.find((e: Body) => e.kind === 'booking' && Number(e.amount) === 9000 && e.reversedBy);
      expect(charge).toMatchObject({ partlyReversed: true });
    });

    test('el porcentaje va de 1 a 100 y solo con plazo para cancelar', async () => {
      const send = (extra: Body) =>
        api()
          .post(`${base()}/amenities`)
          .set(as('adminA'))
          .send({ name: 'Cancha ' + unique('c'), opensAt: '09:00', closesAt: '20:00', price: 100, ...extra });
      const noTerm = await send({ lateCancelPercent: 50 });
      expect(noTerm.status).toBe(400);
      expect(noTerm.body.errors[0]).toMatchObject({
        field: 'lateCancelPercent',
        message: 'El porcentaje por cancelar tarde va con un plazo para cancelar sin cargo.',
      });
      expect((await send({ freeCancelHours: 24, lateCancelPercent: 0 })).status).toBe(400);
      expect((await send({ freeCancelHours: 24, lateCancelPercent: 101 })).status).toBe(400);
      // Sin porcentaje, cancelar tarde cobra el precio entero, como hasta ahora.
      const whole = await send({ freeCancelHours: 24 });
      expect(whole.body).toMatchObject({ lateCancelPercent: null });
    });

    test('cambiar el plazo después no toca las reservas hechas; sin precio no hay plazo', async () => {
      const b = (await booked('ownerA', parrilla, uf10, tomorrow(), '09:00', '11:00')) as Booking & Body;
      await api()
        .post(`${base()}/amenities/${parrilla}`)
        .set(as('adminA'))
        .send({ opensAt: '09:00', closesAt: '23:00', maxUpcomingPerLot: 10, price: 6000, freeCancelHours: null })
        .expect(201);
      const seen = (await mine('ownerA')).find((x) => x.id === b.id) as Booking & Body;
      expect(seen).toMatchObject({ freeCancelHours: 72, lateCancel: true });
      const bad = await api()
        .post(`${base()}/amenities`)
        .set(as('adminA'))
        .send({ name: 'Cancha ' + unique('c'), opensAt: '09:00', closesAt: '20:00', freeCancelHours: 24 });
      expect(bad.status).toBe(400);
      expect(bad.body.errors[0]).toMatchObject({ field: 'freeCancelHours', message: 'El plazo para cancelar sin cargo va con un precio.' });
      const tooLong = await api()
        .post(`${base()}/amenities`)
        .set(as('adminA'))
        .send({ name: 'Cancha ' + unique('c'), opensAt: '09:00', closesAt: '20:00', price: 10, freeCancelHours: 1000 });
      expect(tooLong.status).toBe(400);
    });
  });
});
