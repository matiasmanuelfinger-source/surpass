import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/authz/permissions';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

/**
 * Presentismo: el jefe de seguridad o la administración cargan el cuadrante (quién trabaja, en qué
 * puesto y de qué hora a qué hora) y lo comparan con los turnos que la guardia abrió de verdad:
 * quién vino, quién llegó tarde, quién se fue antes y quién faltó. Los turnos que nadie planeó
 * figuran aparte. Las horas salen en una planilla para liquidar sueldos.
 */
describe('presentismo', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let postId: string;
  let rondinPostId: string;
  let retiredPostId: string;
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
  const post = (who: string, path: string, body: Record<string, unknown> = {}, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/${path}`)
      .set(as(who))
      .send(body);
  const get = (who: string, path: string, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/${path}`)
      .set(as(who));
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  /** Un día en hora de Argentina, contado desde hoy. */
  const day = (offset = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
      new Date(Date.now() + offset * 86_400_000),
    );
  /** Cada prueba usa su propia persona para que los turnos no se pisen entre pruebas. */
  let guardCounter = 0;
  const newGuard = async (role: Role = 'guard') => {
    const name = `guard${++guardCounter}`;
    users[name] = await createUser(db, { role, communityId: barrioA });
    tokens[name] = await login(app, users[name]);
    return name;
  };
  type Slot = Record<string, unknown> & { id: string };
  const plan = async (who: string, body: Record<string, unknown>) => {
    const res = await post('chiefA', 'duty-slots', { userId: users[who].id, guardPostId: postId, ...body });
    expect(res.status).toBe(201);
    return res.body as Slot;
  };
  /** Un turno real ya cargado, con sus horas: la guardia no puede abrir turnos en el pasado. */
  const worked = (who: string, startedAt: string, endedAt: string | null, guardPostId = postId) =>
    sql(
      barrioA,
      `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
       values ($1, $2, $3, $4, $5) returning id`,
      [barrioA, guardPostId, users[who].id, startedAt, endedAt],
    );
  /** La hora en Argentina de un día dado, como instante. */
  const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-03:00`).toISOString();
  const report = async (from = day(-1), to = day(1)) => {
    const res = await get('chiefA', `duty-slots?from=${from}&to=${to}`).expect(200);
    return res.body as { slots: Slot[]; unplanned: Record<string, unknown>[] };
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio del Cuadrante' });
    barrioB = await createCommunity(db);
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [{ id: postId }, { id: rondinPostId }, { id: retiredPostId }] = await sql(
      barrioA,
      `insert into guard_posts (community_id, gate_id, name, retired_at)
       values ($1, $2, 'Garita 1', null), ($1, $2, 'Rondín', null), ($1, $2, 'Garita vieja', now()) returning id`,
      [barrioA, gate],
    );
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
      rondinA: await createUser(db, { role: 'patrol_guard', communityId: barrioA }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el cuadrante', () => {
    test('el jefe carga el turno de un guardia en un puesto, y queda auditado', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(1), from: '08:00', until: '16:00' });
      expect(slot).toMatchObject({
        userId: users[who].id,
        guardName: 'Usuario de Prueba',
        guardPostName: 'Garita 1',
        date: day(1),
        from: '08:00',
        until: '16:00',
        status: 'upcoming',
      });
      expect(slot.startsAt).toBe(at(day(1), '08:00'));
      const audit = (await auditOf('duty_slot.create')).find((a) => a.detail.slotId === slot.id);
      expect(audit?.actor_user_id).toBe(users.chiefA.id);
    });

    test('un turno de noche termina al día siguiente', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(1), from: '22:00', until: '06:00' });
      expect(slot.endsAt).toBe(at(day(2), '06:00'));
      expect(slot).toMatchObject({ from: '22:00', until: '06:00', plannedMinutes: 480 });
    });

    test('al rondín se lo puede cargar sin puesto', async () => {
      const res = await post('chiefA', 'duty-slots', {
        userId: users.rondinA.id,
        guardPostId: null,
        date: day(1),
        from: '20:00',
        until: '23:00',
      });
      expect(res.status).toBe(201);
      expect(res.body.guardPostName).toBeNull();
    });

    test('solo se carga a gente de la guardia de este barrio', async () => {
      for (const userId of [users.ownerA.id, users.adminA.id, users.guardB.id, randomUUID()]) {
        const res = await post('chiefA', 'duty-slots', {
          userId,
          guardPostId: postId,
          date: day(1),
          from: '08:00',
          until: '16:00',
        });
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Esa persona no es de la guardia de este barrio.');
      }
    });

    test('el puesto tiene que existir y estar en servicio', async () => {
      const who = await newGuard();
      const retired = await post('chiefA', 'duty-slots', {
        userId: users[who].id,
        guardPostId: retiredPostId,
        date: day(1),
        from: '08:00',
        until: '16:00',
      });
      expect(retired.status).toBe(409);
      expect(retired.body.message).toBe('Ese puesto está dado de baja.');
      const missing = await post('chiefA', 'duty-slots', {
        userId: users[who].id,
        guardPostId: randomUUID(),
        date: day(1),
        from: '08:00',
        until: '16:00',
      });
      expect(missing.status).toBe(404);
    });

    test.each([
      [{ from: '8:00' }, null],
      [{ until: '25:00' }, null],
      [{ date: 'mañana' }, null],
      [{ from: '08:00', until: '08:00' }, 'Desde y hasta no pueden ser la misma hora.'],
    ])('rechaza un horario inválido: %j', async (change, message) => {
      const res = await post('chiefA', 'duty-slots', {
        userId: users.rondinA.id,
        guardPostId: postId,
        date: day(1),
        from: '08:00',
        until: '16:00',
        ...change,
      });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('una persona no tiene dos turnos que se pisen; otra sí puede estar a la misma hora', async () => {
      const [one, two] = [await newGuard(), await newGuard()];
      const first = await plan(one, { date: day(2), from: '08:00', until: '16:00' });
      const overlap = await post('chiefA', 'duty-slots', {
        userId: users[one].id,
        guardPostId: postId,
        date: day(2),
        from: '15:00',
        until: '23:00',
      });
      expect(overlap.status).toBe(409);
      expect(overlap.body.message).toBe('Esa persona ya tiene un turno en ese horario.');
      await plan(two, { date: day(2), from: '15:00', until: '23:00' });
      await plan(one, { date: day(2), from: '16:00', until: '23:00' });
      await post('chiefA', `duty-slots/${first.id}/cancel`).expect(201);
      await plan(one, { date: day(2), from: '09:00', until: '12:00' });
    });

    test('un turno se quita del cuadrante una vez y deja de figurar', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(1), from: '06:00', until: '07:00' });
      const res = await post('chiefA', `duty-slots/${slot.id}/cancel`);
      expect(res.status).toBe(201);
      const again = await post('chiefA', `duty-slots/${slot.id}/cancel`);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese turno ya estaba quitado del cuadrante.');
      expect((await report()).slots.map((s) => s.id)).not.toContain(slot.id);
      expect((await auditOf('duty_slot.cancel')).some((a) => a.detail.slotId === slot.id)).toBe(true);
      const none = await post('chiefA', `duty-slots/${randomUUID()}/cancel`);
      expect(none.status).toBe(404);
      expect(none.body.message).toBe('Ese turno no está en el cuadrante de este barrio.');
    });

    test('la lista de la guardia para elegir trae solo a la gente de la guardia', async () => {
      const list = (await get('chiefA', 'duty-slots/guards').expect(200)).body as { id: string; role: string }[];
      const ids = list.map((g) => g.id);
      expect(ids).toEqual(expect.arrayContaining([users.rondinA.id, users.supervisorA.id, users.chiefA.id]));
      expect(ids).not.toContain(users.ownerA.id);
      expect(ids).not.toContain(users.adminA.id);
      expect(ids).not.toContain(users.guardB.id);
      expect(list.find((g) => g.id === users.rondinA.id)?.role).toBe('patrol_guard');
    });

    test('los puestos para elegir son los que están en servicio, sin decir quién está de turno', async () => {
      const list = (await get('adminA', 'duty-slots/posts').expect(200)).body as Record<string, unknown>[];
      expect(list.map((p) => p.id)).toContain(postId);
      expect(list.map((p) => p.id)).not.toContain(retiredPostId);
      expect(Object.keys(list[0]).sort()).toEqual(['gateName', 'id', 'name']);
      await get('supervisorA', 'duty-slots/posts').expect(403);
      // La lista del puesto, con quién está de turno, sigue siendo solo para la guardia.
      await get('adminA', 'guard/posts').expect(403);
    });

    test('la administración también arma el cuadrante; el supervisor, la guardia y el personal no', async () => {
      const who = await newGuard();
      const res = await post('adminA', 'duty-slots', {
        userId: users[who].id,
        guardPostId: postId,
        date: day(3),
        from: '08:00',
        until: '16:00',
      });
      expect(res.status).toBe(201);
      for (const someone of ['supervisorA', 'staffA', 'rondinA', 'ownerA']) {
        await post(someone, 'duty-slots', {
          userId: users[who].id,
          guardPostId: postId,
          date: day(4),
          from: '08:00',
          until: '16:00',
        }).expect(403);
        await get(someone, `duty-slots?from=${day()}&to=${day()}`).expect(403);
      }
    });
  });

  describe('quién vino y quién no', () => {
    const slotIn = async (list: Slot[], id: string) => list.find((s) => s.id === id) as Slot;

    test('llegó a horario y sigue en el puesto', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      await worked(who, at(day(-1), '08:05'), null);
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({
        status: 'present',
        late: false,
        leftEarly: false,
        onDuty: true,
        leftAt: null,
      });
    });

    test('llegó tarde: dice cuántos minutos', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      await worked(who, at(day(-1), '08:25'), at(day(-1), '16:05'));
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({
        status: 'present',
        late: true,
        lateMinutes: 25,
        leftEarly: false,
        onDuty: false,
        arrivedAt: at(day(-1), '08:25'),
        leftAt: at(day(-1), '16:05'),
        workedMinutes: 460,
      });
    });

    test('se fue antes', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      await worked(who, at(day(-1), '07:55'), at(day(-1), '15:00'));
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({
        status: 'present',
        late: false,
        leftEarly: true,
        workedMinutes: 425,
      });
    });

    test('dentro de los diez minutos no es tarde ni se fue antes', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      await worked(who, at(day(-1), '08:10'), at(day(-1), '15:50'));
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({ late: false, leftEarly: false });
    });

    test('si abrió dos turnos en el horario, cuenta desde el primero hasta el último', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      await worked(who, at(day(-1), '08:00'), at(day(-1), '12:00'));
      await worked(who, at(day(-1), '12:30'), at(day(-1), '16:00'));
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({
        arrivedAt: at(day(-1), '08:00'),
        leftAt: at(day(-1), '16:00'),
        workedMinutes: 450,
      });
    });

    test('un turno real que cubre dos turnos seguidos reparte sus horas: cada uno cuenta lo suyo', async () => {
      const who = await newGuard();
      const morning = await plan(who, { date: day(-1), from: '06:00', until: '14:00' });
      const afternoon = await plan(who, { date: day(-1), from: '14:00', until: '22:00' });
      await worked(who, at(day(-1), '05:50'), at(day(-1), '22:10'));
      const { slots } = await report();
      // La mañana se lleva los 10 minutos de antes; la tarde, los 10 de después.
      expect(await slotIn(slots, morning.id)).toMatchObject({ status: 'present', late: false, leftEarly: false, workedMinutes: 490 });
      expect(await slotIn(slots, afternoon.id)).toMatchObject({ status: 'present', late: false, leftEarly: false, workedMinutes: 490 });
    });

    test('con un hueco entre dos turnos, lo trabajado en el hueco va al primero', async () => {
      const who = await newGuard();
      const first = await plan(who, { date: day(-1), from: '06:00', until: '10:00' });
      const second = await plan(who, { date: day(-1), from: '11:00', until: '15:00' });
      await worked(who, at(day(-1), '06:00'), at(day(-1), '15:00'));
      const { slots } = await report();
      expect(await slotIn(slots, first.id)).toMatchObject({ workedMinutes: 300 });
      expect(await slotIn(slots, second.id)).toMatchObject({ workedMinutes: 240 });
    });

    test('llegar antes a un turno no se recorta por otro turno que ese día no pisó', async () => {
      const who = await newGuard();
      await plan(who, { date: day(-1), from: '00:00', until: '04:00' });
      const later = await plan(who, { date: day(-1), from: '14:00', until: '22:00' });
      await worked(who, at(day(-1), '13:30'), at(day(-1), '22:00'));
      expect(await slotIn((await report()).slots, later.id)).toMatchObject({ workedMinutes: 510 });
    });

    test('también reparte si se mira un solo día y el otro turno es del día siguiente', async () => {
      const who = await newGuard();
      const night = await plan(who, { date: day(-2), from: '22:00', until: '06:00' });
      await plan(who, { date: day(-1), from: '06:00', until: '14:00' });
      await worked(who, at(day(-2), '22:00'), at(day(-1), '14:00'));
      const { slots } = await report(day(-2), day(-2));
      expect(await slotIn(slots, night.id)).toMatchObject({ workedMinutes: 480 });
    });

    test('faltó: no abrió ningún turno', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({
        status: 'absent',
        arrivedAt: null,
        workedMinutes: 0,
      });
    });

    test('lo que todavía no empezó está por venir', async () => {
      const who = await newGuard();
      const slot = await plan(who, { date: day(1), from: '08:00', until: '16:00' });
      expect(await slotIn((await report()).slots, slot.id)).toMatchObject({ status: 'upcoming' });
    });

    test('un turno que nadie planeó figura aparte', async () => {
      const who = await newGuard();
      const [shift] = await worked(who, at(day(-1), '02:00'), at(day(-1), '04:00'));
      const { unplanned } = await report();
      expect(unplanned.find((u) => u.shiftId === shift.id)).toMatchObject({
        userId: users[who].id,
        guardName: 'Usuario de Prueba',
        guardPostName: 'Garita 1',
        startedAt: at(day(-1), '02:00'),
        endedAt: at(day(-1), '04:00'),
        workedMinutes: 120,
      });
    });

    test('el rango va de una fecha a otra, de hasta 31 días', async () => {
      await get('chiefA', `duty-slots?from=${day(1)}&to=${day()}`).expect(400);
      const long = await get('chiefA', `duty-slots?from=${day(-40)}&to=${day()}`);
      expect(long.status).toBe(400);
      expect(JSON.stringify(long.body)).toContain('Elegí hasta 31 días.');
    });

    test('la planilla trae las horas de cada turno y la descarga queda auditada', async () => {
      const who = await newGuard();
      await plan(who, { date: day(-1), from: '08:00', until: '16:00' });
      await worked(who, at(day(-1), '08:25'), at(day(-1), '16:05'));
      const res = await get('chiefA', `duty-slots/sheet?from=${day(-1)}&to=${day(-1)}`).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['cache-control']).toBe('private, no-store');
      const text = res.text.replace(/^\uFEFF/, '');
      expect(text.split('\r\n')[0]).toBe('Día;Persona;Puesto;Desde;Hasta;Llegó;Se fue;Horas trabajadas;Estado');
      expect(text).toContain(';Garita 1;08:00;16:00;08:25;16:05;7:40;Llegó tarde (25 min)');
      expect((await auditOf('attendance.download')).length).toBeGreaterThan(0);
    });

    test('otro barrio no ve este cuadrante', async () => {
      await get('guardB', `duty-slots?from=${day()}&to=${day()}`, barrioB).expect(403);
      const adminB = await createUser(db, { role: 'community_admin', communityId: barrioB });
      const token = await login(app, adminB);
      const res = await api()
        .get(`${base(barrioB)}/duty-slots?from=${day(-1)}&to=${day(1)}`)
        .set({ Authorization: `Bearer ${token}` });
      expect(res.status).toBe(200);
      expect(res.body.slots).toEqual([]);
    });
  });

  describe('el turno del rondín', () => {
    test('toma un puesto, sus rondas quedan en ese turno y lo cierra', async () => {
      const posts = (await get('rondinA', 'guard/posts').expect(200)).body as { id: string }[];
      expect(posts.map((p) => p.id)).toContain(rondinPostId);
      const opened = await post('rondinA', 'shifts', { guardPostId: rondinPostId });
      expect(opened.status).toBe(201);
      expect((await get('rondinA', 'shifts/current').expect(200)).body.shift.id).toBe(opened.body.id);

      const [{ id: pointId }] = await sql(
        barrioA,
        "insert into checkpoints (community_id, name) values ($1, 'Plaza') returning id",
        [barrioA],
      );
      const [{ id: routeId }] = await sql(
        barrioA,
        "insert into patrol_routes (community_id, name, checkpoint_ids, max_minutes) values ($1, 'Corto', $2, 30) returning id",
        [barrioA, [pointId]],
      );
      const round = await post('rondinA', 'patrols', { routeId });
      expect(round.status).toBe(201);
      const [{ shift_id }] = await sql<{ shift_id: string }>(barrioA, 'select shift_id from patrols where id = $1', [
        round.body.id,
      ]);
      expect(shift_id).toBe(opened.body.id);
      await post('rondinA', `patrols/${round.body.id}/end`, { note: 'Fin de la prueba' }).expect(201);

      // La nota de traspaso va al libro del puesto, que el rondín no escribe.
      await post('rondinA', 'shifts/current/close', { handoverNote: 'Todo tranquilo' }).expect(403);
      expect((await get('rondinA', 'shifts/current').expect(200)).body.shift.id).toBe(opened.body.id);
      await post('rondinA', 'shifts/current/close').expect(200);
      // Cerrar el turno cierra también esa sesión: para seguir, vuelve a ingresar.
      tokens.rondinA = await login(app, users.rondinA);
      expect((await get('rondinA', 'shifts/current').expect(200)).body.shift).toBeNull();
    });

    test('el rondín no registra ingresos ni lee el traspaso; un vecino no toma puestos', async () => {
      await get('rondinA', 'shifts/current/handover').expect(403);
      await get('ownerA', 'guard/posts').expect(403);
      await post('ownerA', 'shifts', { guardPostId: postId }).expect(403);
    });
  });
});
