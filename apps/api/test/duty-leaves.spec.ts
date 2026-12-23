import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/authz/permissions';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

type Body = Record<string, unknown>;
interface Slot {
  id: string;
  userId: string;
  date: string;
  from: string;
  until: string;
  status: string;
  leave: { id: string; kind: string } | null;
  replacesName: string | null;
}

/**
 * Francos, licencias y reemplazos del cuadrante. El jefe de seguridad o la administración cargan
 * a una persona de la guardia un franco, vacaciones, enfermedad u otra licencia por días. Ese día
 * no se le cargan turnos, al copiar la semana se saltea, y un turno que ya tenía no cuenta como
 * falta. Para cubrirlo, el turno se pasa a otra persona: el original se quita y el nuevo dice a
 * quién reemplaza.
 */
describe('francos, licencias y reemplazos', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let otro: string;
  let postId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const post = (who: string, path: string, body: Body = {}) =>
    api().post(`/communities/${barrio}/${path}`).set(as(who)).send(body);
  const get = (who: string, path: string) => api().get(`/communities/${barrio}/${path}`).set(as(who));
  /** Un día en hora de Argentina, contado desde hoy. */
  const day = (offset = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
      new Date(Date.now() + offset * 86_400_000),
    );
  let counter = 0;
  const newGuard = async (role: Role = 'guard') => {
    const name = `guardia${++counter}`;
    users[name] = await createUser(db, { role, communityId: barrio });
    await db.query('update users set full_name = $2 where id = $1', [users[name].id, `Guardia ${counter}`]);
    tokens[name] = await login(app, users[name]);
    return name;
  };
  const plan = (who: string, date: string, from = '08:00', until = '16:00') =>
    post('chief', 'duty-slots', { userId: users[who].id, guardPostId: postId, date, from, until });
  const leave = (who: string, body: Body) =>
    post('chief', 'duty-slots/leaves', { userId: users[who].id, kind: 'day_off', ...body });
  const slotsOn = async (date: string, to = date) =>
    (await get('chief', `duty-slots?from=${date}&to=${to}`).expect(200)).body.slots as Slot[];

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio de los Francos' });
    otro = await createCommunity(db);
    const gate = await createGate(db, barrio, 'Acceso principal');
    [{ id: postId }] = await sql(
      `insert into guard_posts (community_id, gate_id, name) values ($1, $2, 'Garita 1') returning id`,
      [barrio, gate],
    );
    Object.assign(users, {
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
      chief: await createUser(db, { role: 'security_chief', communityId: barrio }),
      supervisor: await createUser(db, { role: 'shift_supervisor', communityId: barrio }),
      staff: await createUser(db, { role: 'community_staff', communityId: barrio }),
      guardOtro: await createUser(db, { role: 'guard', communityId: otro }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('cargar', () => {
    test('el jefe carga un franco, queda en la lista y en la auditoría', async () => {
      const g = await newGuard();
      const res = await leave(g, { fromDate: day(3), toDate: day(4), note: 'Pidió el fin de semana' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        userId: users[g].id,
        guardName: `Guardia ${counter}`,
        kind: 'day_off',
        fromDate: day(3),
        toDate: day(4),
        note: 'Pidió el fin de semana',
        createdByName: expect.any(String),
      });
      const list = (await get('chief', `duty-slots/leaves?from=${day(4)}&to=${day(10)}`).expect(200)).body;
      expect(list.map((l: Body) => l.id)).toContain(res.body.id);
      const before = (await get('chief', `duty-slots/leaves?from=${day(5)}&to=${day(10)}`).expect(200)).body;
      expect(before.map((l: Body) => l.id)).not.toContain(res.body.id);
      const [audit] = await sql<{ detail: Body }>(
        `select detail from audit_log where action = 'duty_leave.create' and entity_id = $1`,
        [res.body.id],
      );
      expect(audit.detail).toMatchObject({ userId: users[g].id, kind: 'day_off', fromDate: day(3), toDate: day(4) });
      expect(JSON.stringify(audit.detail)).not.toContain('fin de semana');
    });

    test('también la administración; el supervisor y el personal no', async () => {
      const g = await newGuard('patrol_guard');
      await post('admin', 'duty-slots/leaves', { userId: users[g].id, kind: 'vacation', fromDate: day(1), toDate: day(14) }).expect(201);
      for (const who of ['supervisor', 'staff', g]) {
        await post(who, 'duty-slots/leaves', { userId: users[g].id, kind: 'sick', fromDate: day(20), toDate: day(20) }).expect(403);
        await get(who, `duty-slots/leaves?from=${day(0)}&to=${day(10)}`).expect(403);
      }
    });

    test.each([
      [{ kind: 'paseo' }, null],
      [{ fromDate: day(5), toDate: day(4) }, 'La fecha de inicio tiene que ser anterior a la de fin.'],
      [{ fromDate: day(0), toDate: day(100) }, 'Una licencia puede ser de hasta 90 días.'],
    ])('rechaza una licencia mal cargada: %j', async (change, message) => {
      const g = await newGuard();
      const res = await leave(g, { fromDate: day(1), toDate: day(1), ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('solo a alguien de la guardia de este barrio', async () => {
      const res = await post('chief', 'duty-slots/leaves', {
        userId: users.guardOtro.id,
        kind: 'day_off',
        fromDate: day(1),
        toDate: day(1),
      });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona no es de la guardia de este barrio.');
    });

    test('dos licencias de la misma persona no se pisan', async () => {
      const g = await newGuard();
      await leave(g, { fromDate: day(10), toDate: day(12) }).expect(201);
      const res = await leave(g, { kind: 'sick', fromDate: day(12), toDate: day(13) });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona ya tiene un franco o una licencia en esos días.');
    });
  });

  describe('qué cambia en el cuadrante', () => {
    test('ese día no se le cargan turnos', async () => {
      const g = await newGuard();
      await leave(g, { kind: 'vacation', fromDate: day(5), toDate: day(6) }).expect(201);
      const res = await plan(g, day(6));
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona tiene vacaciones ese día.');
      await plan(g, day(7)).expect(201);
    });

    test('un turno que ya tenía no cuenta como falta: figura con su licencia', async () => {
      const g = await newGuard();
      // Un turno de ayer que no tomó.
      const [slot] = await sql(
        `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by)
         values ($1, $2, $3, (($4::date + time '08:00') at time zone 'America/Argentina/Buenos_Aires'),
                 (($4::date + time '16:00') at time zone 'America/Argentina/Buenos_Aires'), $5) returning id`,
        [barrio, users[g].id, postId, day(-1), users.chief.id],
      );
      expect((await slotsOn(day(-1))).find((s) => s.id === slot.id)).toMatchObject({ status: 'absent', leave: null });
      const created = await leave(g, { kind: 'sick', fromDate: day(-1), toDate: day(-1) }).expect(201);
      expect((await slotsOn(day(-1))).find((s) => s.id === slot.id)).toMatchObject({
        status: 'on_leave',
        leave: { id: created.body.id, kind: 'sick' },
      });

      // Quitada la licencia, vuelve a ser falta. Quitarla de nuevo no se puede.
      await post('chief', `duty-slots/leaves/${created.body.id}/cancel`).expect(201);
      expect((await slotsOn(day(-1))).find((s) => s.id === slot.id)).toMatchObject({ status: 'absent', leave: null });
      const again = await post('chief', `duty-slots/leaves/${created.body.id}/cancel`);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese franco o licencia ya estaba quitado.');
      const [audit] = await sql(`select id from audit_log where action = 'duty_leave.cancel' and entity_id = $1`, [
        created.body.id,
      ]);
      expect(audit).toBeTruthy();
      const list = (await get('chief', `duty-slots/leaves?from=${day(-1)}&to=${day(-1)}`).expect(200)).body;
      expect(list.map((l: Body) => l.id)).not.toContain(created.body.id);
    });

    test('al copiar la semana, el día de franco se saltea con el motivo', async () => {
      const g = await newGuard();
      const base = 200 + counter * 14;
      await plan(g, day(base)).expect(201);
      await plan(g, day(base + 1)).expect(201);
      await leave(g, { fromDate: day(base + 8), toDate: day(base + 8) }).expect(201);
      const res = await post('chief', 'duty-slots/copy-week', { from: day(base), weeks: 1 }).expect(201);
      expect(res.body.created).toBe(1);
      expect(res.body.skipped).toEqual([
        { guardName: `Guardia ${counter}`, date: day(base + 8), from: '08:00', until: '16:00', reason: 'Tiene franco ese día.' },
      ]);
    });

    test('de otro barrio no existe', async () => {
      const g = await newGuard();
      const created = await leave(g, { fromDate: day(30), toDate: day(30) }).expect(201);
      const res = await api()
        .post(`/communities/${otro}/duty-slots/leaves/${created.body.id}/cancel`)
        .set(as('chief'));
      expect(res.status).toBe(403);
    });
  });

  describe('reemplazos', () => {
    test('el turno pasa a otra persona: el original se quita y el nuevo dice a quién reemplaza', async () => {
      const ausente = await newGuard();
      const ausenteName = `Guardia ${counter}`;
      const reemplazo = await newGuard();
      const created = await plan(ausente, day(40), '22:00', '06:00').expect(201);
      const res = await post('chief', `duty-slots/${created.body.id}/replace`, { userId: users[reemplazo].id });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        userId: users[reemplazo].id,
        date: day(40),
        from: '22:00',
        until: '06:00',
        guardPostId: postId,
        replacesName: ausenteName,
      });
      const slots = await slotsOn(day(40));
      expect(slots.map((s) => s.id)).toContain(res.body.id);
      expect(slots.map((s) => s.id)).not.toContain(created.body.id);
      const [audit] = await sql<{ detail: Body }>(
        `select detail from audit_log where action = 'duty_slot.replace' and entity_id = $1`,
        [res.body.id],
      );
      expect(audit.detail).toMatchObject({ userId: users[reemplazo].id, replacedUserId: users[ausente].id });

      const twice = await post('chief', `duty-slots/${created.body.id}/replace`, { userId: users[reemplazo].id });
      expect(twice.status).toBe(409);
      expect(twice.body.message).toBe('Ese turno ya estaba quitado del cuadrante.');
    });

    test('no con la misma persona, ni con alguien de licencia o con otro turno en ese horario', async () => {
      const a = await newGuard();
      const b = await newGuard();
      const c = await newGuard();
      const slot = (await plan(a, day(45)).expect(201)).body as Slot;
      const same = await post('chief', `duty-slots/${slot.id}/replace`, { userId: users[a].id });
      expect(same.status).toBe(400);
      expect(same.body.message).toBe('Elegí a otra persona para el reemplazo.');

      await leave(b, { fromDate: day(45), toDate: day(45) }).expect(201);
      const onLeave = await post('chief', `duty-slots/${slot.id}/replace`, { userId: users[b].id });
      expect(onLeave.status).toBe(409);
      expect(onLeave.body.message).toBe('Esa persona tiene franco ese día.');

      await plan(c, day(45), '12:00', '20:00').expect(201);
      const busy = await post('chief', `duty-slots/${slot.id}/replace`, { userId: users[c].id });
      expect(busy.status).toBe(409);
      expect(busy.body.message).toBe('Esa persona ya tiene un turno en ese horario.');

      // Nada se quitó: el turno original sigue.
      expect((await slotsOn(day(45))).map((s) => s.id)).toContain(slot.id);
      await post('supervisor', `duty-slots/${slot.id}/replace`, { userId: users[c].id }).expect(403);
    });
  });
});
