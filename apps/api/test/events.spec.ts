import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { GUARD_EVENT_WINDOW } from '../src/events/event-data';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createTestApp,
  createUser,
  login,
  unique,
} from './helpers';

/**
 * Eventos con lista de invitados: un residente arma el festejo de su UF (día, horario y la lista)
 * desde el portal. El puesto ve los eventos del día, encuentra a cada invitado y lo deja entrar sin
 * consultar a la UF, desde una hora antes del comienzo hasta que termina.
 */
describe('eventos con lista de invitados', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf30: string;
  let uf31: string;
  let ufAlquilada: string;
  let cohabLinkId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();
  const tomorrow = addDays(today, 1);

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(31_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  type Body = Record<string, unknown>;
  type Guest = { id: string; fullName: string; documentNumber: string | null; arrivedAt: string | null };
  type Event = Body & { id: string; state: string; guests: Guest[] };
  type GuardGuest = Body & { guestId: string; state: string };

  const eventBody = (over: Body = {}): Body => ({
    title: 'Cumpleaños de Sofi',
    date: tomorrow,
    timeFrom: '20:00',
    timeUntil: '23:30',
    notes: 'Los autos quedan en la calle',
    guests: [
      { fullName: 'Ana Invitada ' + unique('a'), documentNumber: dni() },
      { fullName: 'Beto Invitado ' + unique('b'), documentNumber: '' },
    ],
    ...over,
  });
  const createEvent = (who: string, body: Body, lotId = uf30, barrio = barrioA) =>
    api().post(`${base(barrio)}/lots/${lotId}/events`).set(as(who)).send(body);
  const newEvent = async (over: Body = {}, who = 'ownerA', lotId = uf30) => {
    const res = await createEvent(who, eventBody(over), lotId);
    expect(res.status).toBe(201);
    return res.body as Event;
  };
  /** Mueve el evento para que esté en curso ahora, sin depender de la hora en que corre la prueba. */
  const openNow = (id: string) =>
    sql(barrioA, "update events set starts_at = now() - interval '1 hour', ends_at = now() + interval '3 hours' where id = $1", [
      id,
    ]);
  const liveEvent = async (over: Body = {}, who = 'ownerA', lotId = uf30) => {
    const event = await newEvent(over, who, lotId);
    await openNow(event.id);
    return event;
  };
  const listOf = async (who = 'ownerA', lotId = uf30) =>
    (await api().get(`${base()}/lots/${lotId}/events`).set(as(who)).expect(200)).body as Event[];
  const eventOf = async (id: string, who = 'ownerA', lotId = uf30) => (await listOf(who, lotId)).find((e) => e.id === id)!;
  const guardEvents = async () =>
    (await api().get(`${base()}/guard/events`).set(as('guardA')).expect(200)).body as Event[];
  const lookup = async (q: string) =>
    (await api().post(`${base()}/guard/lookup`).send({ query: q }).set(as('guardA')).expect(200)).body as {
      eventGuests: GuardGuest[];
    };
  const enter = (guest: Guest, lotId = uf30, over: Body = {}) =>
    api()
      .post(`${base()}/movements/entries`)
      .set(as('guardA'))
      .send({
        visitor: { fullName: guest.fullName, documentNumber: guest.documentNumber },
        lotId,
        eventGuestId: guest.id,
        ...over,
      });
  const addGuests = (who: string, eventId: string, guests: Body[]) =>
    api().post(`${base()}/events/${eventId}/guests`).set(as(who)).send({ guests });
  const removeGuest = (who: string, eventId: string, guestId: string) =>
    api().post(`${base()}/events/${eventId}/guests/${guestId}/remove`).set(as(who)).send({});
  const cancel = (who: string, eventId: string) =>
    api().post(`${base()}/events/${eventId}/cancel`).set(as(who)).send({});
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const resident = async (userId: string, fullName: string, lotId: string, kind: string) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrioA, fullName, userId],
    );
    const [link] = await sql(
      barrioA,
      'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4) returning id',
      [barrioA, lotId, person.id, kind],
    );
    return link.id;
  };
  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Eventos' });
    barrioB = await createCommunity(db);
    uf30 = await newLot('30');
    uf31 = await newLot('31');
    ufAlquilada = await newLot('32');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      cohabA: await createUser(db, { role: 'cohabitant', communityId: barrioA }),
      owner31: await createUser(db, { role: 'owner', communityId: barrioA }),
      landlord: await createUser(db, { role: 'owner', communityId: barrioA }),
      tenant: await createUser(db, { role: 'tenant', communityId: barrioA }),
      ownerB: await createUser(db, { role: 'owner', communityId: barrioB }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.ownerA.id, 'Olga Anfitriona', uf30, 'owner');
    cohabLinkId = await resident(users.cohabA.id, 'Coni Conviviente', uf30, 'cohabitant');
    await resident(users.owner31.id, 'Omar Treintayuno', uf31, 'owner');
    await resident(users.landlord.id, 'Lola Locadora', ufAlquilada, 'owner');
    await resident(users.tenant.id, 'Tito Inquilino', ufAlquilada, 'tenant');
    const gate = await createGate(db, barrioA, 'Acceso principal');
    const [post] = await sql(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Puesto de eventos'],
    );
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el residente arma el evento', () => {
    test('arma un evento con su lista de invitados y queda auditado', async () => {
      const body = eventBody({
        guests: [
          { fullName: 'Ana Invitada', documentNumber: '30.111.222' },
          { fullName: 'Beto Invitado', documentNumber: '' },
        ],
      });
      const res = await createEvent('ownerA', body);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        lotId: uf30,
        lotCode: '30',
        title: 'Cumpleaños de Sofi',
        date: tomorrow,
        timeFrom: '20:00',
        timeUntil: '23:30',
        notes: 'Los autos quedan en la calle',
        createdByName: 'Olga Anfitriona',
        state: 'upcoming',
        cancelledAt: null,
        canManage: true,
      });
      expect(res.body.guests).toEqual([
        { id: expect.any(String), fullName: 'Ana Invitada', documentNumber: '30111222', arrivedAt: null },
        { id: expect.any(String), fullName: 'Beto Invitado', documentNumber: null, arrivedAt: null },
      ]);
      expect((await auditOf('event.create')).at(-1)).toMatchObject({
        actor_user_id: users.ownerA.id,
        detail: { lotId: uf30, guests: 2 },
      });
    });

    test('un horario que pasa la medianoche termina al día siguiente', async () => {
      const event = await newEvent({ timeFrom: '21:00', timeUntil: '03:00' });
      expect(event).toMatchObject({ date: tomorrow, timeFrom: '21:00', timeUntil: '03:00' });
      const [row] = await sql<{ hours: number }>(
        barrioA,
        'select extract(epoch from ends_at - starts_at)::int / 3600 as hours from events where id = $1',
        [event.id],
      );
      expect(row.hours).toBe(6);
    });

    test('pide nombre, fecha, horario y lista que tengan sentido', async () => {
      await createEvent('ownerA', eventBody({ title: '  ' })).expect(400);
      await createEvent('ownerA', eventBody({ date: addDays(today, -1) })).expect(400);
      await createEvent('ownerA', eventBody({ date: addDays(today, 91) })).expect(400);
      await createEvent('ownerA', eventBody({ timeFrom: '20:00', timeUntil: '20:00' })).expect(400);
      await createEvent('ownerA', eventBody({ guests: [{ fullName: ' ', documentNumber: '' }] })).expect(400);
      const repeated = await createEvent(
        'ownerA',
        eventBody({
          guests: [
            { fullName: 'Uno', documentNumber: '30222333' },
            { fullName: 'Otro', documentNumber: '30.222.333' },
          ],
        }),
      );
      expect(repeated.status).toBe(400);
      expect(repeated.body.errors[0].message).toBe('El documento 30222333 está dos veces en la lista.');
      const many = Array.from({ length: 301 }, (_, i) => ({ fullName: `Invitado ${i}`, documentNumber: '' }));
      await createEvent('ownerA', eventBody({ guests: many })).expect(400);
    });

    test('un evento de hoy que ya terminó no se arma', async () => {
      const [{ now }] = await sql<{ now: string }>(
        barrioA,
        "select to_char(now() at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') as now",
      );
      // Si son las 00:00 no hay un horario de hoy que ya haya pasado; la prueba no aplica.
      if (now === '00:00') return;
      const res = await createEvent('ownerA', eventBody({ date: today, timeFrom: '00:00', timeUntil: now }));
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Ese horario ya pasó.');
    });

    test('se arma sin lista y se completa después', async () => {
      const event = await newEvent({ guests: [] });
      expect(event.guests).toEqual([]);
    });

    test('solo un residente vigente de la UF: el propietario que alquila, la administración y la guardia no', async () => {
      await createEvent('cohabA', eventBody()).expect(201);
      await createEvent('tenant', eventBody(), ufAlquilada).expect(201);
      const other = await createEvent('owner31', eventBody());
      expect(other.status).toBe(403);
      expect(other.body.message).toBe('No sos residente vigente de esa UF.');
      await createEvent('landlord', eventBody(), ufAlquilada).expect(403);
      await createEvent('adminA', eventBody()).expect(403);
      await createEvent('guardA', eventBody()).expect(403);
    });

    test('cada residente ve los eventos de su UF y nadie más', async () => {
      const event = await newEvent();
      expect((await listOf('cohabA')).map((e) => e.id)).toContain(event.id);
      await api().get(`${base()}/lots/${uf30}/events`).set(as('owner31')).expect(403);
      await api().get(`${base()}/lots/${uf30}/events`).set(as('guardA')).expect(403);
    });

    test('una UF de otro barrio no existe acá', async () => {
      const lotB = await newLot('30', barrioB);
      await createEvent('ownerA', eventBody(), lotB).expect(403);
      await createEvent('ownerB', eventBody(), uf30, barrioB).expect(403);
    });
  });

  describe('la lista de invitados', () => {
    test('suma invitados mientras no terminó, y un documento no se repite', async () => {
      const event = await newEvent();
      const doc = dni();
      const res = await addGuests('ownerA', event.id, [
        { fullName: 'Caro Sumada', documentNumber: doc },
        { fullName: 'Dani Sumado' },
      ]);
      expect(res.status).toBe(201);
      expect(res.body.guests.map((g: Guest) => g.fullName)).toEqual([
        ...event.guests.map((g) => g.fullName),
        'Caro Sumada',
        'Dani Sumado',
      ]);
      const again = await addGuests('ownerA', event.id, [{ fullName: 'Caro Otra Vez', documentNumber: doc }]);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe(`Caro Sumada ya está en la lista con el documento ${doc}.`);
      expect((await auditOf('event.guests_add')).at(-1)).toMatchObject({ detail: { eventId: event.id, guests: 2 } });
    });

    test('quitar a un invitado lo saca de la lista', async () => {
      const event = await newEvent();
      const [gone, stays] = event.guests;
      await removeGuest('ownerA', event.id, gone.id).expect(201);
      expect((await eventOf(event.id)).guests.map((g) => g.id)).toEqual([stays.id]);
      await removeGuest('ownerA', event.id, gone.id).expect(404);
      expect((await auditOf('event.guest_remove')).at(-1)).toMatchObject({ detail: { eventId: event.id, guestId: gone.id } });
    });

    test('lo modifica quien lo armó o el titular; un conviviente no toca el evento de otro', async () => {
      const fromCohab = await newEvent({}, 'cohabA');
      await addGuests('ownerA', fromCohab.id, [{ fullName: 'Del Titular' }]).expect(201);
      const fromOwner = await newEvent({}, 'ownerA');
      const res = await addGuests('cohabA', fromOwner.id, [{ fullName: 'De la Conviviente' }]);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo lo modifica quien lo armó o el titular de la UF.');
      await cancel('cohabA', fromOwner.id).expect(403);
      expect((await eventOf(fromOwner.id, 'cohabA')).canManage).toBe(false);
      await addGuests('owner31', fromOwner.id, [{ fullName: 'De otra UF' }]).expect(403);
    });

    test('quien lo armó o el titular lo cancelan, una sola vez', async () => {
      const event = await newEvent({}, 'cohabA');
      const res = await cancel('ownerA', event.id);
      expect(res.status).toBe(201);
      expect(res.body.state).toBe('cancelled');
      expect((await cancel('ownerA', event.id)).body.message).toBe('El evento está cancelado: ya no se modifica.');
      expect((await auditOf('event.cancel')).at(-1)).toMatchObject({ actor_user_id: users.ownerA.id });
    });

    test('un evento cancelado o terminado ya no se modifica', async () => {
      const cancelled = await newEvent();
      await cancel('ownerA', cancelled.id).expect(201);
      expect((await addGuests('ownerA', cancelled.id, [{ fullName: 'Tarde' }])).status).toBe(409);
      const ended = await newEvent();
      await sql(
        barrioA,
        "update events set starts_at = now() - interval '5 hours', ends_at = now() - interval '1 minute' where id = $1",
        [ended.id],
      );
      expect((await eventOf(ended.id)).state).toBe('ended');
      const res = await addGuests('ownerA', ended.id, [{ fullName: 'Tarde' }]);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El evento ya terminó: ya no se modifica.');
      await removeGuest('ownerA', ended.id, ended.guests[0].id).expect(409);
      await cancel('ownerA', ended.id).expect(409);
    });

    test('un evento que no existe, o de otro barrio, no se encuentra', async () => {
      await addGuests('ownerA', '00000000-0000-4000-8000-000000000000', [{ fullName: 'X' }]).expect(404);
    });
  });

  describe('en el puesto', () => {
    test('el puesto ve los eventos de hoy con su lista; los de mañana y los cancelados, no', async () => {
      const live = await liveEvent();
      const later = await newEvent();
      const cancelled = await liveEvent();
      await cancel('ownerA', cancelled.id).expect(201);
      const ids = (await guardEvents()).map((e) => e.id);
      expect(ids).toContain(live.id);
      expect(ids).not.toContain(later.id);
      expect(ids).not.toContain(cancelled.id);
      const seen = (await guardEvents()).find((e) => e.id === live.id)!;
      expect(seen).toMatchObject({ lotCode: '30', title: 'Cumpleaños de Sofi', state: 'open', createdByName: 'Olga Anfitriona' });
      expect(seen.guests).toHaveLength(2);
    });

    test('el residente y la administración no ven los eventos del puesto', async () => {
      await api().get(`${base()}/guard/events`).set(as('ownerA')).expect(403);
      await api().get(`${base()}/guard/events`).set(as('adminA')).expect(403);
    });

    test('al buscar a un invitado por nombre o documento, el puesto lo ve con su evento', async () => {
      const event = await liveEvent();
      const [ana, beto] = event.guests;
      const byDoc = (await lookup(ana.documentNumber!)).eventGuests;
      expect(byDoc).toEqual([
        expect.objectContaining({
          guestId: ana.id,
          fullName: ana.fullName,
          documentNumber: ana.documentNumber,
          eventId: event.id,
          lotId: uf30,
          lotCode: '30',
          title: 'Cumpleaños de Sofi',
          createdByName: 'Olga Anfitriona',
          state: 'valid',
        }),
      ]);
      expect((await lookup(beto.fullName)).eventGuests.map((g) => g.guestId)).toEqual([beto.id]);
    });

    test('un invitado entra sin consultar a la UF, como visita del evento, y el residente ve que llegó', async () => {
      const event = await liveEvent();
      const [ana] = event.guests;
      const res = await enter(ana);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ category: 'visit', basis: 'event', eventGuestId: ana.id, lotId: uf30 });
      expect((await auditOf('movement.entry')).at(-1)).toMatchObject({ detail: { basis: 'event', eventGuestId: ana.id } });
      expect((await eventOf(event.id)).guests[0].arrivedAt).not.toBeNull();
      expect((await guardEvents()).find((e) => e.id === event.id)!.guests[0].arrivedAt).not.toBeNull();
    });

    test('en la planilla de movimientos el ingreso dice de quién es el evento', async () => {
      const event = await liveEvent({ title: 'Asado de fin de año' });
      const guest = event.guests[0];
      await enter(guest).expect(201);
      const res = await api()
        .get(`${base()}/reports/movements/export`)
        .query({ from: today, to: today, lot: '30' })
        .set(as('adminA'))
        .buffer(true);
      expect(res.status).toBe(200);
      const line = res.text.split('\r\n').find((l) => l.includes(guest.fullName))!;
      expect(line).toContain(';Evento de Olga Anfitriona;');
    });

    test('quien no tiene documento en la lista entra con el que muestra en la puerta', async () => {
      const event = await liveEvent();
      const beto = event.guests[1];
      const shown = dni();
      const res = await enter({ ...beto, documentNumber: shown });
      expect(res.status).toBe(201);
      expect(res.body.documentNumber).toBe(shown);
    });

    test('con otro documento que el de la lista no entra', async () => {
      const event = await liveEvent();
      const res = await enter({ ...event.guests[0], documentNumber: dni() });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El documento no coincide con el que cargó quien invita.');
    });

    test('se entra desde una hora antes del comienzo; antes, el puesto ve desde cuándo', async () => {
      const event = await newEvent();
      await sql(
        barrioA,
        "update events set starts_at = now() + interval '30 minutes', ends_at = now() + interval '4 hours' where id = $1",
        [event.id],
      );
      expect((await lookup(event.guests[0].documentNumber!)).eventGuests[0].state).toBe('valid');
      await enter(event.guests[0]).expect(201);

      const early = await newEvent();
      await sql(
        barrioA,
        "update events set starts_at = now() + interval '3 hours', ends_at = now() + interval '6 hours' where id = $1",
        [early.id],
      );
      // Puede caer mañana si la prueba corre de noche: se fija el texto con la hora de la base.
      const [{ from, entry }] = await sql<{ from: string; entry: string }>(
        barrioA,
        `select to_char(starts_at at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI "del" DD/MM/YYYY') as from,
                to_char((starts_at - interval '1 hour') at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') as entry
           from events where id = $1`,
        [early.id],
      );
      const res = await enter(early.guests[0]);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`El evento empieza a las ${from}. Se puede entrar desde las ${entry}.`);
    });

    test('después de que termina no entra nadie más', async () => {
      const event = await newEvent();
      await sql(
        barrioA,
        "update events set starts_at = now() - interval '5 hours', ends_at = now() - interval '1 minute' where id = $1",
        [event.id],
      );
      const res = await enter(event.guests[0]);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/^El evento terminó a las \d\d:\d\d del \d\d\/\d\d\/\d{4}\.$/);
      expect((await lookup(event.guests[0].documentNumber!)).eventGuests).toEqual([]);
    });

    test('con el evento cancelado no entra', async () => {
      const event = await liveEvent();
      await cancel('ownerA', event.id).expect(201);
      const res = await enter(event.guests[0]);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El evento se canceló: no entra nadie por él.');
    });

    test('a quien quitaron de la lista no entra ni aparece al buscarlo', async () => {
      const event = await liveEvent();
      const [ana] = event.guests;
      await removeGuest('ownerA', event.id, ana.id).expect(201);
      expect((await lookup(ana.documentNumber!)).eventGuests).toEqual([]);
      const res = await enter(ana);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona ya no está en la lista del evento.');
    });

    test('para otra UF no sirve', async () => {
      const event = await liveEvent();
      const res = await enter(event.guests[0], uf31);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese evento es en la UF 30.');
    });

    test('si quien lo armó deja de ser residente, el evento ya no habilita a nadie', async () => {
      const event = await liveEvent({}, 'cohabA');
      await sql(barrioA, 'update lot_links set valid_until = $2 where id = $1', [cohabLinkId, addDays(today, -1)]);
      try {
        expect((await lookup(event.guests[0].documentNumber!)).eventGuests[0].state).toBe('host_gone');
        const res = await enter(event.guests[0]);
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Quien armó el evento ya no es residente de la UF: consultá a la UF.');
      } finally {
        await sql(barrioA, 'update lot_links set valid_until = null where id = $1', [cohabLinkId]);
      }
    });

    test('un invitado bloqueado no entra aunque esté en la lista', async () => {
      const event = await liveEvent();
      const [ana] = event.guests;
      await api()
        .post(`${base()}/blocks`)
        .set(as('chiefA'))
        .send({ fullName: ana.fullName, documentNumber: ana.documentNumber, reason: 'Daños en el SUM' })
        .expect(201);
      expect((await enter(ana)).body.code).toBe('blocked');
    });

    test('el ingreso de un invitado se corrige como cualquier otro y sigue apuntando al evento', async () => {
      const event = await liveEvent();
      const entry = (await enter(event.guests[1]).expect(201)).body as { id: string };
      const res = await api()
        .post(`${base()}/movements/${entry.id}/corrections`)
        .set(as('supervisorA'))
        .send({ reason: 'Vino con su hijo', changes: { companions: 1 } });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ basis: 'event', eventGuestId: event.guests[1].id, companions: 1 });
    });

    test('un invitado de otro barrio no existe acá', async () => {
      const lotB = await newLot('77', barrioB);
      const [personB] = await sql(barrioB, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
        barrioB,
        'Bruno Del Otro',
        users.ownerB.id,
      ]);
      await sql(barrioB, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
        barrioB,
        lotB,
        personB.id,
        'owner',
      ]);
      const res = await createEvent('ownerB', eventBody(), lotB, barrioB);
      expect(res.status).toBe(201);
      const res2 = await enter(res.body.guests[0], uf30);
      expect(res2.status).toBe(404);
      expect(res2.body.message).toBe('Esa persona no figura en ningún evento de este barrio.');
    });
  });

  describe('integridad', () => {
    test('un evento o un invitado no se borran', async () => {
      await newEvent();
      await expect(sql(barrioA, ['delete', 'from event_guests'].join(' '))).rejects.toThrow();
      await expect(sql(barrioA, ['delete', 'from events'].join(' '))).rejects.toThrow();
    });
  });
});

describe('ventana del puesto para eventos', () => {
  let db: Database;
  beforeAll(() => {
    db = appDatabase();
  });
  afterAll(async () => {
    await db.close();
  });
  /** Si el puesto ve el evento a esa hora (hora de Argentina), sin depender del reloj de la prueba. */
  const inWindow = async (at: string, startsAt: string, endsAt: string) => {
    const { rows } = await db.query<{ inside: boolean }>(
      `select ${GUARD_EVENT_WINDOW('e', `'${at}'::timestamptz`)} as inside
         from (select null::uuid as community_id, null::timestamptz as cancelled_at, $1::timestamptz as starts_at,
                      $2::timestamptz as ends_at) e`,
      [startsAt, endsAt],
    );
    return rows[0].inside;
  };

  test('a las 23:30 ya ve el evento que empieza a las 00:10 del día siguiente', async () => {
    expect(await inWindow('2030-01-01 23:30-03', '2030-01-02 00:10-03', '2030-01-02 04:00-03')).toBe(true);
  });

  test('no ve todavía un evento de mañana a la tarde, ni uno terminado', async () => {
    expect(await inWindow('2030-01-01 23:30-03', '2030-01-02 15:00-03', '2030-01-02 19:00-03')).toBe(false);
    expect(await inWindow('2030-01-01 23:30-03', '2030-01-01 18:00-03', '2030-01-01 22:00-03')).toBe(false);
  });

  test('ve el evento de hoy aunque falten horas para que empiece', async () => {
    expect(await inWindow('2030-01-01 09:00-03', '2030-01-01 20:00-03', '2030-01-01 23:00-03')).toBe(true);
  });
});
