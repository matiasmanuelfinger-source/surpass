import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Rondas: la administración o el jefe de seguridad marcan puntos de control en el barrio (cada
 * uno con su código impreso) y arman recorridos con esos puntos. El rondín o el guardia empieza
 * una ronda, marca cada punto con su código al pasar y la ronda termina sola al marcar el último;
 * si la corta antes, dice por qué. El supervisor ve las rondas del día, las incompletas y las
 * demoradas. Las rondas y sus marcas no se editan ni se borran.
 */
describe('rondas', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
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

  type Body = Record<string, unknown>;
  type Point = { id: string; name: string; code: string; retiredAt: string | null };
  type Round = Body & {
    id: string;
    status: string;
    late: boolean;
    points: { checkpointId: string; name: string; scannedAt: string | null }[];
  };
  const post = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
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
  let counter = 0;
  const point = async (name = `Punto ${++counter}`, who = 'adminA', barrio = barrioA) => {
    const res = await post(who, 'checkpoints', { name, hint: 'Junto al poste de luz' }, barrio);
    expect(res.status).toBe(201);
    return res.body as Point;
  };
  const route = async (points: Point[], extra: Body = {}) => {
    const res = await post('adminA', 'patrol-routes', {
      name: `Recorrido ${++counter}`,
      maxMinutes: 45,
      checkpointIds: points.map((p) => p.id),
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; name: string };
  };
  const start = async (routeId: string, who = 'rondinA') => {
    const res = await post(who, 'patrols', { routeId });
    expect(res.status).toBe(201);
    return res.body as Round;
  };
  const scan = (who: string, roundId: string, code: string) => post(who, `patrols/${roundId}/scans`, { code });
  const end = (who: string, roundId: string, body: Body = {}) => post(who, `patrols/${roundId}/end`, body);
  /** Que cada prueba de rondas empiece sin rondas en curso de nadie. */
  const finishOpenRounds = async () => {
    for (const who of ['rondinA', 'guardA', 'supervisorA']) {
      const current = (await get(who, 'patrols/current').expect(200)).body.round as Round | null;
      if (current) await end(who, current.id, { note: 'Fin de la prueba' }).expect(201);
    }
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Rondas' });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      rondinA: await createUser(db, { role: 'patrol_guard', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
      rondinB: await createUser(db, { role: 'patrol_guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('puntos de control', () => {
    test('la administración da de alta un punto y ve su código para imprimirlo', async () => {
      const res = await post('adminA', 'checkpoints', { name: '  Portón del fondo ', hint: 'Lado de la laguna' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Portón del fondo', hint: 'Lado de la laguna', retiredAt: null });
      expect(res.body.code).toMatch(/^PC[A-Z2-7]{8}$/);
      const list = (await get('adminA', 'checkpoints').expect(200)).body as Point[];
      expect(list.find((p) => p.id === res.body.id)?.code).toBe(res.body.code);
      const audit = (await auditOf('checkpoint.create')).find((a) => a.detail.checkpointId === res.body.id);
      expect(audit?.actor_user_id).toBe(users.adminA.id);
    });

    test('el jefe de seguridad también arma los puntos; el personal, la guardia y los vecinos no', async () => {
      await point(undefined, 'chiefA');
      for (const who of ['staffA', 'guardA', 'rondinA', 'supervisorA', 'ownerA']) {
        await post(who, 'checkpoints', { name: 'No' }).expect(403);
        await get(who, 'checkpoints').expect(403);
      }
    });

    test('pide nombre y no repite el de otro punto en servicio', async () => {
      const empty = await post('adminA', 'checkpoints', { name: ' ' });
      expect(empty.status).toBe(400);
      expect(JSON.stringify(empty.body)).toContain('Escribí el nombre del punto.');
      await point('Garita norte');
      const twice = await post('adminA', 'checkpoints', { name: 'garita NORTE' });
      expect(twice.status).toBe(409);
      expect(twice.body.message).toBe('Ya hay un punto con ese nombre.');
    });

    test('se cambia el nombre y la indicación', async () => {
      const p = await point();
      const res = await post('adminA', `checkpoints/${p.id}`, { name: 'Plaza central', hint: 'Al lado del tobogán' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Plaza central', hint: 'Al lado del tobogán', code: p.code });
    });

    test('cambiar el código deja de aceptar el impreso', async () => {
      const p = await point();
      const res = await post('adminA', `checkpoints/${p.id}/new-code`);
      expect(res.status).toBe(201);
      expect(res.body.code).not.toBe(p.code);
      expect(res.body.code).toMatch(/^PC[A-Z2-7]{8}$/);
      const audit = (await auditOf('checkpoint.new_code')).find((a) => a.detail.checkpointId === p.id);
      expect(audit).toBeDefined();
    });

    test('se da de baja y se reactiva; si está en un recorrido, primero se lo saca', async () => {
      const used = await point();
      const r = await route([used]);
      const blocked = await post('adminA', `checkpoints/${used.id}/retire`);
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toBe(`Ese punto está en el recorrido ${r.name}: sacalo antes de darlo de baja.`);

      const free = await point();
      const retired = await post('adminA', `checkpoints/${free.id}/retire`);
      expect(retired.status).toBe(201);
      expect(retired.body.retiredAt).not.toBeNull();
      await post('adminA', `checkpoints/${free.id}/retire`).expect(409);
      const back = await post('adminA', `checkpoints/${free.id}/reactivate`);
      expect(back.body.retiredAt).toBeNull();
    });

    test('un punto de otro barrio no existe acá', async () => {
      const p = await point(undefined, 'adminB', barrioB);
      const res = await post('adminA', `checkpoints/${p.id}`, { name: 'Otro' });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El punto no existe en este barrio.');
    });
  });

  describe('recorridos', () => {
    test('se arma con los puntos en orden y lo ve la guardia, sin los códigos', async () => {
      const [a, b, c] = [await point(), await point(), await point()];
      const res = await post('adminA', 'patrol-routes', {
        name: 'Perímetro de noche',
        maxMinutes: 40,
        checkpointIds: [c.id, a.id, b.id],
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Perímetro de noche', maxMinutes: 40, retiredAt: null });
      expect(res.body.checkpoints.map((p: Body) => p.id)).toEqual([c.id, a.id, b.id]);
      const forGuard = (await get('guardA', 'patrol-routes').expect(200)).body as Body[];
      const mine = forGuard.find((r) => r.id === res.body.id) as Body & { checkpoints: Body[] };
      expect(mine.checkpoints.map((p) => p.name)).toEqual([c.name, a.name, b.name]);
      expect(JSON.stringify(forGuard)).not.toContain(a.code);
      expect((await auditOf('patrol_route.create')).some((x) => x.detail.routeId === res.body.id)).toBe(true);
    });

    test.each([
      [{ checkpointIds: [] }, 'Elegí al menos un punto.'],
      [{ maxMinutes: 2 }, null],
      [{ maxMinutes: 600 }, null],
      [{ name: '' }, 'Escribí el nombre del recorrido.'],
    ])('rechaza un recorrido inválido: %j', async (change, message) => {
      const p = await point();
      const res = await post('adminA', 'patrol-routes', {
        name: 'Malo',
        maxMinutes: 30,
        checkpointIds: [p.id],
        ...change,
      });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('no repite un punto ni usa uno dado de baja o de otro barrio', async () => {
      const p = await point();
      const twice = await post('adminA', 'patrol-routes', {
        name: 'Doble',
        maxMinutes: 30,
        checkpointIds: [p.id, p.id],
      });
      expect(twice.status).toBe(400);
      expect(JSON.stringify(twice.body)).toContain('Un punto figura dos veces.');
      const retired = await point();
      await post('adminA', `checkpoints/${retired.id}/retire`).expect(201);
      const other = await point(undefined, 'adminB', barrioB);
      for (const bad of [retired.id, other.id, randomUUID()]) {
        const res = await post('adminA', 'patrol-routes', { name: 'Raro', maxMinutes: 30, checkpointIds: [p.id, bad] });
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Algún punto no existe o está dado de baja.');
      }
    });

    test('se cambia, y dado de baja no se ofrece a la guardia', async () => {
      const [a, b] = [await point(), await point()];
      const r = await route([a]);
      const changed = await post('adminA', `patrol-routes/${r.id}`, {
        name: 'Calle principal',
        maxMinutes: 20,
        checkpointIds: [b.id, a.id],
      });
      expect(changed.status).toBe(201);
      expect(changed.body.checkpoints.map((p: Body) => p.id)).toEqual([b.id, a.id]);
      await post('adminA', `patrol-routes/${r.id}/retire`).expect(201);
      const forGuard = (await get('guardA', 'patrol-routes').expect(200)).body as Body[];
      expect(forGuard.map((x) => x.id)).not.toContain(r.id);
      const forAdmin = (await get('adminA', 'patrol-routes').expect(200)).body as Body[];
      expect(forAdmin.find((x) => x.id === r.id)?.retiredAt).not.toBeNull();
      await post('adminA', `patrol-routes/${r.id}/reactivate`).expect(201);
    });

    test('la guardia no arma recorridos y los vecinos no los ven', async () => {
      await post('guardA', 'patrol-routes', { name: 'X', maxMinutes: 30, checkpointIds: [] }).expect(403);
      await get('ownerA', 'patrol-routes').expect(403);
    });
  });

  describe('la ronda', () => {
    beforeEach(finishOpenRounds);

    test('el rondín empieza una ronda y la ve en curso, con los puntos en orden', async () => {
      const [a, b] = [await point(), await point()];
      const r = await route([b, a]);
      const round = await start(r.id);
      expect(round).toMatchObject({ routeName: r.name, status: 'in_progress', late: false, scanned: 0, total: 2 });
      expect(round.points).toEqual([
        { checkpointId: b.id, name: b.name, scannedAt: null },
        { checkpointId: a.id, name: a.name, scannedAt: null },
      ]);
      expect((await get('rondinA', 'patrols/current').expect(200)).body.round.id).toBe(round.id);
      const audit = (await auditOf('patrol.start')).find((x) => x.detail.patrolId === round.id);
      expect(audit?.actor_user_id).toBe(users.rondinA.id);
    });

    test('sin ronda en curso, no hay ronda actual', async () => {
      const res = await get('guardA', 'patrols/current').expect(200);
      expect(res.body).toEqual({ round: null });
    });

    test('una sola ronda en curso por persona', async () => {
      const r = await route([await point()]);
      await start(r.id);
      const again = await post('rondinA', 'patrols', { routeId: r.id });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ya tenés una ronda en curso: terminala antes de empezar otra.');
      await start(r.id, 'guardA');
    });

    test('un recorrido dado de baja o que no existe no se recorre', async () => {
      const r = await route([await point()]);
      await post('adminA', `patrol-routes/${r.id}/retire`).expect(201);
      const res = await post('rondinA', 'patrols', { routeId: r.id });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese recorrido está dado de baja.');
      const none = await post('rondinA', 'patrols', { routeId: randomUUID() });
      expect(none.status).toBe(404);
      expect(none.body.message).toBe('El recorrido no existe en este barrio.');
    });

    test('marca cada punto con su código, escrito como venga, y termina sola al marcar el último', async () => {
      const [a, b] = [await point(), await point()];
      const round = await start((await route([a, b])).id);
      const first = await scan('rondinA', round.id, ` ${b.code.toLowerCase().slice(0, 6)} ${b.code.slice(6)} `);
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ status: 'in_progress', scanned: 1 });
      expect(first.body.points[1].scannedAt).not.toBeNull();
      const last = await scan('rondinA', round.id, a.code);
      expect(last.body).toMatchObject({ status: 'completed', scanned: 2, endNote: null });
      expect(last.body.endedAt).not.toBeNull();
      expect((await get('rondinA', 'patrols/current').expect(200)).body).toEqual({ round: null });
      const audit = (await auditOf('patrol.end')).find((x) => x.detail.patrolId === round.id);
      expect(audit?.detail).toMatchObject({ status: 'completed', missing: 0 });
    });

    test('un punto que no es de la ronda, o ya marcado, no cuenta', async () => {
      const [a, b, outside] = [await point(), await point(), await point()];
      const round = await start((await route([a, b])).id);
      const wrong = await scan('rondinA', round.id, outside.code);
      expect(wrong.status).toBe(409);
      expect(wrong.body.message).toBe('Ese punto no es de esta ronda.');
      await scan('rondinA', round.id, a.code).expect(201);
      const twice = await scan('rondinA', round.id, a.code);
      expect(twice.status).toBe(409);
      expect(twice.body.message).toBe('Ese punto ya lo marcaste en esta ronda.');
    });

    test('un código inventado, viejo o de otro barrio no es de ningún punto', async () => {
      const a = await point();
      const round = await start((await route([a])).id);
      const old = a.code;
      await post('adminA', `checkpoints/${a.id}/new-code`).expect(201);
      const other = await point(undefined, 'adminB', barrioB);
      for (const code of [old, other.code, 'PCAAAAAAAA']) {
        const res = await scan('rondinA', round.id, code);
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Ese código no es de ningún punto de control del barrio.');
      }
      const garbage = await scan('rondinA', round.id, 'hola');
      expect(garbage.status).toBe(400);
      expect(JSON.stringify(garbage.body)).toContain('Escribí el código que figura en el punto.');
    });

    test('cortarla antes pide el motivo y deja anotado lo que faltó', async () => {
      const [a, b] = [await point(), await point()];
      const round = await start((await route([a, b])).id);
      await scan('rondinA', round.id, a.code).expect(201);
      const noNote = await end('rondinA', round.id);
      expect(noNote.status).toBe(400);
      expect(noNote.body.message).toBe('Escribí por qué no pasaste por todos los puntos.');
      const res = await end('rondinA', round.id, { note: 'Se cortó la luz en el fondo' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'incomplete',
        scanned: 1,
        total: 2,
        endNote: 'Se cortó la luz en el fondo',
      });
      const audit = (await auditOf('patrol.end')).find((x) => x.detail.patrolId === round.id);
      expect(audit?.detail).toMatchObject({ status: 'incomplete', missing: 1 });
    });

    test('terminada, no admite marcas ni otro final', async () => {
      const [a, b] = [await point(), await point()];
      const round = await start((await route([a, b])).id);
      await end('rondinA', round.id, { note: 'Lluvia' }).expect(201);
      const late = await scan('rondinA', round.id, b.code);
      expect(late.status).toBe(409);
      expect(late.body.message).toBe('Esa ronda ya terminó.');
      await end('rondinA', round.id, { note: 'Otra vez' }).expect(409);
    });

    test('nadie marca ni termina la ronda de otro', async () => {
      const a = await point();
      const round = await start((await route([a])).id);
      for (const who of ['guardA', 'supervisorA']) {
        const res = await scan(who, round.id, a.code);
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('La ronda no existe en este barrio.');
        await end(who, round.id, { note: 'No' }).expect(404);
      }
    });

    test('la administración y los vecinos no hacen rondas', async () => {
      const r = await route([await point()]);
      await post('adminA', 'patrols', { routeId: r.id }).expect(403);
      await post('ownerA', 'patrols', { routeId: r.id }).expect(403);
    });
  });

  describe('las rondas del día', () => {
    beforeEach(finishOpenRounds);

    const today = (at = new Date()) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(at);
    const ofDay = async (who: string, date = today()) =>
      (await get(who, `patrols?date=${date}`).expect(200)).body as (Round & { guardName: string })[];

    test('el supervisor, el jefe y la administración ven quién hizo cada ronda y cómo terminó', async () => {
      const [a, b] = [await point(), await point()];
      const r = await route([a, b]);
      const done = await start(r.id);
      await scan('rondinA', done.id, a.code).expect(201);
      await scan('rondinA', done.id, b.code).expect(201);
      const open = await start(r.id, 'guardA');
      for (const who of ['supervisorA', 'chiefA', 'adminA']) {
        const list = await ofDay(who);
        expect(list.find((x) => x.id === done.id)).toMatchObject({
          status: 'completed',
          guardName: 'Usuario de Prueba',
          routeName: r.name,
          scanned: 2,
          total: 2,
        });
        expect(list.find((x) => x.id === open.id)?.status).toBe('in_progress');
      }
      await get('guardA', `patrols?date=${today()}`).expect(403);
      await get('staffA', `patrols?date=${today()}`).expect(403);
    });

    test('una ronda que pasa sus minutos figura demorada', async () => {
      const a = await point();
      const r = await route([a], { maxMinutes: 30 });
      const [old] = await sql(
        barrioA,
        `insert into patrols (community_id, route_id, route_name, checkpoint_ids, max_minutes, guard_user, guard_name, started_at)
         values ($1, $2, $3, $4, 30, $5, 'Rondín de Ayer', now() - interval '2 hours') returning id`,
        [barrioA, r.id, r.name, [a.id], users.supervisorA.id],
      );
      // Se mira el día en que empezó: pasada la medianoche, hace dos horas fue ayer.
      const list = await ofDay('chiefA', today(new Date(Date.now() - 2 * 3600 * 1000)));
      expect(list.find((x) => x.id === old.id)).toMatchObject({ status: 'in_progress', late: true });
      const fresh = await start(r.id);
      expect(fresh.late).toBe(false);
    });

    test('otro día no trae las de hoy, y la fecha tiene que ser válida', async () => {
      const r = await route([await point()]);
      const round = await start(r.id);
      expect((await ofDay('chiefA', '2020-01-01')).map((x) => x.id)).not.toContain(round.id);
      await get('chiefA', 'patrols?date=ayer').expect(400);
    });

    test('la administración de otro barrio no ve estas rondas', async () => {
      const r = await route([await point()]);
      const round = await start(r.id);
      const inB = (await get('adminB', `patrols?date=${today()}`, barrioB).expect(200)).body as Round[];
      expect(inB.map((x) => x.id)).not.toContain(round.id);
      await get('adminB', `patrols?date=${today()}`).expect(403);
    });

    test('las rondas y sus marcas no se editan ni se borran', async () => {
      const a = await point();
      const round = await start((await route([a])).id);
      await scan('rondinA', round.id, a.code).expect(201);
      await expect(sql(barrioA, "update patrols set guard_name = 'Otro' where id = $1", [round.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from patrol_scans where patrol_id = $1', [round.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from patrol_ends where patrol_id = $1', [round.id])).rejects.toThrow();
    });
  });

  describe('rondas programadas', () => {
    beforeEach(finishOpenRounds);

    /** La hora de Argentina de ahora más tantos minutos, como HH:MM, y si sigue siendo hoy. */
    const localTime = (plusMinutes = 0) => {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Argentina/Buenos_Aires',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date());
      const minutes =
        Number(parts.find((p) => p.type === 'hour')!.value) * 60 +
        Number(parts.find((p) => p.type === 'minute')!.value) +
        plusMinutes;
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        text: `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`,
        today: minutes >= 0 && minutes < 24 * 60,
      };
    };
    type Slot = { routeId: string; time: string; state: string; patrol: (Body & { guardName: string }) | null };
    const schedule = async (who = 'chiefA') =>
      (await get(who, 'patrol-schedule').expect(200)).body as { date: string; slots: Slot[] };
    const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

    test('un recorrido guarda sus días y horarios, ordenados', async () => {
      const r = await route([await point()], { weekdays: [5, 1], times: ['22:00', '08:00'] });
      expect(r).toMatchObject({ weekdays: [1, 5], times: ['08:00', '22:00'] });
      const sinHorario = await route([await point()]);
      expect(sinHorario).toMatchObject({ weekdays: EVERY_DAY, times: [] });
    });

    test.each([
      [{ times: ['25:00'] }, 'Escribí cada horario en 24 h, como 22:00.'],
      [{ times: ['08:00', '08:00'] }, 'Un horario figura dos veces.'],
      [{ times: ['08:00'], weekdays: [] }, 'Elegí al menos un día.'],
      [{ weekdays: [0] }, null],
    ])('rechaza horarios inválidos: %j', async (change, message) => {
      const a = await point();
      const res = await post('adminA', 'patrol-routes', {
        name: 'Con horario',
        maxMinutes: 30,
        checkpointIds: [a.id],
        ...change,
      });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('la ronda de este horario le toca ahora y pasa a en curso cuando alguien la empieza', async () => {
      const now = localTime();
      const r = await route([await point(), await point()], { weekdays: EVERY_DAY, times: [now.text] });
      const before = (await schedule()).slots.find((x) => x.routeId === r.id);
      expect(before).toMatchObject({ time: now.text, state: 'due', patrol: null });
      const round = await start(r.id);
      const after = (await schedule('supervisorA')).slots.find((x) => x.routeId === r.id);
      expect(after).toMatchObject({ state: 'in_progress', patrol: { id: round.id, guardName: 'Usuario de Prueba' } });
    });

    test('pasada la media hora sin ronda, la de ese horario no se hizo', async () => {
      const past = localTime(-45);
      if (!past.today) return; // Recién pasada la medianoche no hay horario de hoy 45 minutos atrás.
      const r = await route([await point()], { weekdays: EVERY_DAY, times: [past.text] });
      expect((await schedule('adminA')).slots.find((x) => x.routeId === r.id)).toMatchObject({ state: 'missed' });
    });

    test('un recorrido dado de baja no tiene rondas programadas', async () => {
      const r = await route([await point()], { weekdays: EVERY_DAY, times: [localTime().text] });
      await post('adminA', `patrol-routes/${r.id}/retire`).expect(201);
      expect((await schedule()).slots.map((x) => x.routeId)).not.toContain(r.id);
    });

    test('la ve también quien hace las rondas; los vecinos y el personal administrativo no', async () => {
      await get('rondinA', 'patrol-schedule').expect(200);
      await get('guardA', 'patrol-schedule').expect(200);
      await get('ownerA', 'patrol-schedule').expect(403);
      await get('staffA', 'patrol-schedule').expect(403);
      await get('adminB', 'patrol-schedule').expect(403);
    });

    test('cada barrio ve solo sus recorridos', async () => {
      const r = await route([await point()], { weekdays: EVERY_DAY, times: [localTime().text] });
      const other = (await get('rondinB', 'patrol-schedule', barrioB).expect(200)).body as { slots: Slot[] };
      expect(other.slots.map((x) => x.routeId)).not.toContain(r.id);
    });
  });
});
