import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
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
 * Obras y contratistas: la administración carga la obra de una UF (empresa, plazo, días y horario)
 * y su personal con el seguro al día. El puesto deja entrar a un obrero solo si la obra rige, está
 * en su horario y su seguro no venció; si no, dice por qué.
 */
describe('obras y contratistas', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf20: string;
  let uf21: string;
  let isoToday: number;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(30_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  type Body = Record<string, unknown>;
  type Work = Body & { id: string; state: string; workers: (Body & { id: string; state: string })[] };
  const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
  const workBody = (over: Body = {}): Body => ({
    lotId: uf20,
    description: 'Construcción de vivienda',
    contractor: 'Constructora del Sur',
    managerName: 'Carlos Capataz',
    managerPhone: '11 5555-2020',
    validFrom: today,
    validUntil: addDays(today, 90),
    weekdays: ALL_DAYS,
    timeFrom: '00:00',
    timeUntil: '23:59',
    ...over,
  });
  const createWork = (who: string, body: Body, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/works`)
      .set(as(who))
      .send(body);
  const newWork = async (over: Body = {}, who = 'adminA') => {
    const res = await createWork(who, workBody(over));
    expect(res.status).toBe(201);
    return res.body as Work;
  };
  const addWorker = (who: string, workId: string, body: Body) =>
    api().post(`${base()}/works/${workId}/workers`).set(as(who)).send(body);
  const newWorker = async (workId: string, over: Body = {}) => {
    const res = await addWorker('adminA', workId, {
      fullName: 'Obrero ' + unique('o'),
      documentNumber: dni(),
      insuranceUntil: addDays(today, 30),
      ...over,
    });
    expect(res.status).toBe(201);
    return res.body as Body & { id: string; documentNumber: string; fullName: string; state: string };
  };
  const listOf = async (who = 'adminA') => (await api().get(`${base()}/works`).set(as(who)).expect(200)).body as Work[];
  const workOf = async (id: string) => (await listOf()).find((w) => w.id === id)!;
  const lookup = async (q: string) =>
    (await api().post(`${base()}/guard/lookup`).send({ query: q }).set(as('guardA')).expect(200)).body as {
      workers: (Body & { workerId: string; state: string })[];
    };
  const enter = (worker: { id: string; fullName: string; documentNumber: string }, lotId = uf20, over: Body = {}) =>
    api()
      .post(`${base()}/movements/entries`)
      .set(as('guardA'))
      .send({
        visitor: { fullName: worker.fullName, documentNumber: worker.documentNumber },
        lotId,
        workerId: worker.id,
        ...over,
      });
  const exitAll = async () => {
    const inside = (await api().get(`${base()}/movements/inside`).set(as('guardA')).expect(200)).body as {
      entryId: string;
    }[];
    for (const entry of inside) {
      await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ entryId: entry.entryId }).expect(201);
    }
  };
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Obras' });
    barrioB = await createCommunity(db);
    uf20 = (
      await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, '20'])
    )[0].id;
    uf21 = (
      await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, '21'])
    )[0].id;
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso de obras');
    const [post] = await sql(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Puesto de obras'],
    );
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.id }).expect(201);
    [{ d: isoToday }] = await sql<{ d: number }>(
      barrioA,
      "select extract(isodow from now() at time zone 'America/Argentina/Buenos_Aires')::int as d",
    );
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('cargar la obra', () => {
    test('la administración carga la obra de una UF y queda auditada', async () => {
      const work = await newWork();
      expect(work).toMatchObject({
        lotId: uf20,
        lotCode: '20',
        description: 'Construcción de vivienda',
        contractor: 'Constructora del Sur',
        managerName: 'Carlos Capataz',
        managerPhone: '11 5555-2020',
        validFrom: today,
        validUntil: addDays(today, 90),
        weekdays: ALL_DAYS,
        timeFrom: '00:00',
        timeUntil: '23:59',
        state: 'active',
        workers: [],
        closedAt: null,
      });
      expect((await auditOf('work.create')).at(-1)).toMatchObject({
        actor_user_id: users.adminA.id,
        detail: { workId: work.id },
      });
    });

    test('el personal de la administración también; la guardia, el jefe de seguridad y el vecino no', async () => {
      await newWork({}, 'staffA');
      for (const who of ['guardA', 'chiefA', 'ownerA']) {
        await createWork(who, workBody()).expect(403);
        await api().get(`${base()}/works`).set(as(who)).expect(403);
      }
    });

    test('pide plazo, días y horario que tengan sentido', async () => {
      await createWork('adminA', workBody({ validUntil: addDays(today, -1) })).expect(400);
      await createWork('adminA', workBody({ timeFrom: '18:00', timeUntil: '08:00' })).expect(400);
      await createWork('adminA', workBody({ weekdays: [] })).expect(400);
      await createWork('adminA', workBody({ weekdays: [0, 8] })).expect(400);
      await createWork('adminA', workBody({ contractor: '  ' })).expect(400);
      await createWork('adminA', workBody({ validUntil: addDays(today, 800) })).expect(400);
    });

    test('una UF de otro barrio no existe acá', async () => {
      const lotB = (
        await sql(barrioB, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioB, '20'])
      )[0].id;
      await createWork('adminA', workBody({ lotId: lotB })).expect(404);
      await createWork('adminB', workBody(), barrioB).expect(404);
    });

    test('se le extiende el plazo o se le cambia el horario, y queda auditado', async () => {
      const work = await newWork();
      const res = await api()
        .patch(`${base()}/works/${work.id}`)
        .set(as('adminA'))
        .send({ validUntil: addDays(today, 120), weekdays: [1, 2, 3, 4, 5], timeFrom: '08:00', timeUntil: '17:00' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        validUntil: addDays(today, 120),
        weekdays: [1, 2, 3, 4, 5],
        timeFrom: '08:00',
        timeUntil: '17:00',
      });
      expect((await auditOf('work.update')).at(-1)).toMatchObject({ detail: { workId: work.id } });
      await api()
        .patch(`${base()}/works/${work.id}`)
        .set(as('adminA'))
        .send({ validUntil: addDays(work.validFrom as string, -1) })
        .expect(400);
    });

    test('se da por terminada con motivo y ya no se modifica', async () => {
      const work = await newWork();
      const res = await api()
        .post(`${base()}/works/${work.id}/close`)
        .set(as('adminA'))
        .send({ reason: 'Terminó la obra' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'closed', closeReason: 'Terminó la obra' });
      expect(
        (await api().post(`${base()}/works/${work.id}/close`).set(as('adminA')).send({ reason: 'otra vez' })).status,
      ).toBe(409);
      await api()
        .patch(`${base()}/works/${work.id}`)
        .set(as('adminA'))
        .send({ validUntil: addDays(today, 10) })
        .expect(409);
      await addWorker('adminA', work.id, {
        fullName: 'Tarde',
        documentNumber: dni(),
        insuranceUntil: addDays(today, 5),
      }).expect(409);
    });

    test('el estado sale de las fechas: por empezar, en curso, vencida', async () => {
      const upcoming = await newWork({ validFrom: addDays(today, 3), validUntil: addDays(today, 30) });
      expect(upcoming.state).toBe('upcoming');
      const [old] = await sql(
        barrioA,
        `insert into works (community_id, lot_id, description, contractor, valid_from, valid_until, weekdays, time_from, time_until,
                            created_by, created_by_name)
         values ($1, $2, 'Pileta', 'Piletas SA', $3, $4, '{1,2,3,4,5}', '08:00', '17:00', $5, 'Admin') returning id`,
        [barrioA, uf21, addDays(today, -60), addDays(today, -1), users.adminA.id],
      );
      expect((await workOf(old.id)).state).toBe('ended');
    });
  });

  describe('el personal de la obra', () => {
    test('se suma con su documento y su seguro, y queda auditado', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id, {
        fullName: '  Juan Albañil ',
        documentNumber: '30.111.222',
        insuranceUntil: addDays(today, 10),
      });
      expect(worker).toMatchObject({
        fullName: 'Juan Albañil',
        documentNumber: '30111222',
        insuranceUntil: addDays(today, 10),
        state: 'valid',
      });
      expect((await workOf(work.id)).workers.map((w) => w.id)).toEqual([worker.id]);
      expect((await auditOf('work.worker_add')).at(-1)).toMatchObject({
        detail: { workId: work.id, workerId: worker.id },
      });
    });

    test('pide documento y un seguro que no esté vencido al cargarlo', async () => {
      const work = await newWork();
      await addWorker('adminA', work.id, { fullName: 'Sin DNI', insuranceUntil: addDays(today, 5) }).expect(400);
      await addWorker('adminA', work.id, {
        fullName: 'Vencido',
        documentNumber: dni(),
        insuranceUntil: addDays(today, -1),
      }).expect(400);
    });

    test('la misma persona no figura dos veces en la misma obra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const res = await addWorker('adminA', work.id, {
        fullName: 'Repetido',
        documentNumber: worker.documentNumber,
        insuranceUntil: addDays(today, 5),
      });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona ya figura en esta obra.');
    });

    test('se le renueva el seguro y se lo quita de la obra, con auditoría', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const renewed = await api()
        .patch(`${base()}/works/${work.id}/workers/${worker.id}`)
        .set(as('adminA'))
        .send({ insuranceUntil: addDays(today, 60) });
      expect(renewed.status).toBe(200);
      expect(renewed.body.insuranceUntil).toBe(addDays(today, 60));
      await api().post(`${base()}/works/${work.id}/workers/${worker.id}/remove`).set(as('adminA')).send({}).expect(201);
      expect((await workOf(work.id)).workers).toEqual([]);
      expect((await auditOf('work.worker_update')).at(-1)).toMatchObject({ detail: { workerId: worker.id } });
      expect((await auditOf('work.worker_remove')).at(-1)).toMatchObject({ detail: { workerId: worker.id } });
      // Quitado, se lo puede volver a sumar.
      await newWorker(work.id, { documentNumber: worker.documentNumber });
    });
  });

  describe('en el puesto', () => {
    afterEach(exitAll);

    test('el guardia encuentra al obrero por documento o por nombre, con su obra', async () => {
      const work = await newWork({ contractor: 'Techos Rápidos' });
      const worker = await newWorker(work.id, { fullName: 'Pedro Techista' });
      for (const q of [worker.documentNumber, 'pedro tech']) {
        const found = (await lookup(q)).workers.find((w) => w.workerId === worker.id);
        expect(found).toMatchObject({
          fullName: 'Pedro Techista',
          workId: work.id,
          lotId: uf20,
          lotCode: '20',
          contractor: 'Techos Rápidos',
          state: 'valid',
        });
      }
    });

    test('con la obra en curso, en horario y el seguro al día, entra sin consultar a la UF', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const res = await enter(worker);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ category: 'provider', basis: 'work', workerId: worker.id, lotId: uf20 });
      expect((await auditOf('movement.entry')).at(-1)).toMatchObject({
        detail: { basis: 'work', workerId: worker.id },
      });
    });

    test('en la planilla de movimientos el ingreso dice que entró por una obra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      await enter(worker).expect(201);
      const res = await api()
        .get(`${base()}/reports/movements/export`)
        .query({ from: today, to: today, lot: '20' })
        .set(as('adminA'))
        .buffer(true);
      expect(res.status).toBe(200);
      const line = res.text.split('\r\n').find((l) => l.includes(worker.fullName))!;
      expect(line).toContain(';Obra de la UF;');
    });

    test('el ingreso de un obrero se corrige como cualquier otro y sigue apuntando a su obra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const entry = (await enter(worker).expect(201)).body as { id: string };
      const res = await api()
        .post(`${base()}/movements/${entry.id}/corrections`)
        .set(as('supervisorA'))
        .send({ reason: 'Vino con un ayudante', changes: { companions: 1 } });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ basis: 'work', workerId: worker.id, companions: 1 });
    });

    test('con el seguro vencido no entra, y el puesto lo ve antes de intentar', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      await sql(barrioA, 'update work_workers set insurance_until = $2 where id = $1', [worker.id, addDays(today, -1)]);
      expect((await lookup(worker.documentNumber)).workers[0].state).toBe('insurance_expired');
      const res = await enter(worker);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        `El seguro de ${worker.fullName} venció el ${addDays(today, -1).split('-').reverse().join('/')}. No puede entrar hasta que la administración cargue el nuevo.`,
      );
    });

    test('fuera de los días de la obra no entra', async () => {
      const work = await newWork({ weekdays: ALL_DAYS.filter((d) => d !== isoToday) });
      const worker = await newWorker(work.id);
      expect((await lookup(worker.documentNumber)).workers[0].state).toBe('out_of_schedule');
      const res = await enter(worker);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/^Hoy no es día de obra\. Trabajan /);
    });

    test('fuera del horario de la obra no entra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const [{ now }] = await sql<{ now: string }>(
        barrioA,
        "select to_char(now() at time zone 'America/Argentina/Buenos_Aires', 'HH24:MI') as now",
      );
      // Un horario que ya terminó o que todavía no empezó, según la hora de la prueba.
      const window =
        now >= '12:00' ? { timeFrom: '00:00', timeUntil: '00:01' } : { timeFrom: '23:58', timeUntil: '23:59' };
      await api().patch(`${base()}/works/${work.id}`).set(as('adminA')).send(window).expect(200);
      expect((await lookup(worker.documentNumber)).workers[0].state).toBe('out_of_schedule');
      const res = await enter(worker);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        `Fuera del horario de la obra: se trabaja de ${window.timeFrom} a ${window.timeUntil}.`,
      );
    });

    test('antes de empezar, vencida o terminada, la obra no deja entrar a nadie', async () => {
      const upcoming = await newWork({ validFrom: addDays(today, 2), validUntil: addDays(today, 30) });
      const early = await newWorker(upcoming.id);
      expect((await enter(early)).body.message).toBe(
        `La obra empieza el ${addDays(today, 2).split('-').reverse().join('/')}.`,
      );

      const closed = await newWork();
      const late = await newWorker(closed.id);
      await api()
        .post(`${base()}/works/${closed.id}/close`)
        .set(as('adminA'))
        .send({ reason: 'Se suspendió' })
        .expect(201);
      expect((await enter(late)).body.message).toBe('La obra está terminada: no entra nadie más.');
      expect((await lookup(late.documentNumber)).workers).toEqual([]);
    });

    test('un obrero quitado de la obra no entra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      await api().post(`${base()}/works/${work.id}/workers/${worker.id}/remove`).set(as('adminA')).send({}).expect(201);
      const res = await enter(worker);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona ya no figura en la obra.');
    });

    test('la obra es de una UF: no sirve para entrar a otra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const res = await enter(worker, uf21);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa obra es de la UF 20.');
    });

    test('si el documento que se presenta no es el del obrero, no entra', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      const res = await enter({ ...worker, documentNumber: dni() });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El documento no coincide con el de la persona cargada en la obra.');
    });

    test('un obrero bloqueado no entra aunque su obra esté en regla', async () => {
      const work = await newWork();
      const worker = await newWorker(work.id);
      await api()
        .post(`${base()}/blocks`)
        .set(as('chiefA'))
        .send({ fullName: worker.fullName, documentNumber: worker.documentNumber, reason: 'Robó herramientas' })
        .expect(201);
      expect((await enter(worker)).body.code).toBe('blocked');
    });

    test('un obrero de otro barrio no sirve acá', async () => {
      const lotB = (
        await sql(barrioB, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioB, '99'])
      )[0].id;
      const res = await createWork('adminB', workBody({ lotId: lotB }), barrioB);
      expect(res.status).toBe(201);
      const added = await api()
        .post(`${base(barrioB)}/works/${res.body.id}/workers`)
        .set(as('adminB'))
        .send({ fullName: 'Ajeno', documentNumber: dni(), insuranceUntil: addDays(today, 5) });
      expect(added.status).toBe(201);
      expect((await enter(added.body, uf20)).status).toBe(404);
    });
  });

  describe('integridad', () => {
    test('una obra o un obrero no se borran', async () => {
      const work = await newWork();
      await newWorker(work.id);
      await expect(sql(barrioA, ['delete', 'from work_workers'].join(' '))).rejects.toThrow();
      await expect(sql(barrioA, ['delete', 'from works'].join(' '))).rejects.toThrow();
    });
  });
});
