import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Obras en el portal: el residente vigente ve las obras de su UF, con su personal y si cada uno
 * puede entrar hoy. Solo las de su UF, nunca las de otra. Las carga la administración.
 */
describe('obras en el portal del residente', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let ufAlquilada: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const mine = (who: string, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/works/mine`)
      .set(as(who));

  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const resident = async (
    userId: string,
    fullName: string,
    lotId: string,
    kind: string,
    until: string | null = null,
  ) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrioA, fullName, userId],
    );
    await sql(
      barrioA,
      `insert into lot_links (community_id, lot_id, person_id, kind, valid_from, valid_until)
       values ($1, $2, $3, $4, case when $5::date is null then null else current_date - 30 end, $5::date)`,
      [barrioA, lotId, person.id, kind, until],
    );
  };
  const newWork = async (lotId: string, over: Body = {}) => {
    const res = await api()
      .post(`${base()}/works`)
      .set(as('adminA'))
      .send({
        lotId,
        description: 'Ampliación de la casa',
        contractor: 'Constructora del Sur',
        managerName: 'Carlos Capataz',
        managerPhone: '11 5555-2020',
        validFrom: today,
        validUntil: addDays(today, 60),
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        timeFrom: '00:00',
        timeUntil: '23:59',
        ...over,
      });
    expect(res.status).toBe(201);
    return res.body as Body & { id: string };
  };
  const addWorker = async (workId: string, fullName: string, insuranceUntil: string) => {
    const res = await api()
      .post(`${base()}/works/${workId}/workers`)
      .set(as('adminA'))
      .send({ fullName, documentNumber: String(20_000_000 + Math.floor(Math.random() * 9_000_000)), insuranceUntil });
    expect(res.status).toBe(201);
    return res.body as Body & { id: string };
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      cohabA: await createUser(db, { role: 'cohabitant', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      landlord: await createUser(db, { role: 'owner', communityId: barrioA }),
      tenant: await createUser(db, { role: 'tenant', communityId: barrioA }),
      ownerB: await createUser(db, { role: 'owner', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.ownerA.id, 'Olga Titular', uf10, 'owner');
    await resident(users.cohabA.id, 'Coni Conviviente', uf10, 'cohabitant');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
    await resident(users.landlord.id, 'Lola Locadora', ufAlquilada, 'owner');
    await resident(users.tenant.id, 'Tito Inquilino', ufAlquilada, 'tenant', addDays(today, 300));
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('el titular ve la obra de su UF con su personal, sin los documentos', async () => {
    const work = await newWork(uf10);
    await addWorker(work.id, 'Beto Albañil', addDays(today, 30));
    // El seguro de Pocho venció ayer: la API no deja cargarlo vencido, así que se lo vence acá.
    const pocho = await addWorker(work.id, 'Pocho Pintor', today);
    await sql(barrioA, 'update work_workers set insurance_until = $2 where id = $1 returning id', [
      pocho.id,
      addDays(today, -1),
    ]);
    const res = await mine('ownerA');
    expect(res.status).toBe(200);
    const listed = (res.body as Body[]).find((w) => w.id === work.id);
    expect(listed).toEqual({
      id: work.id,
      lotCode: '10',
      description: 'Ampliación de la casa',
      contractor: 'Constructora del Sur',
      managerName: 'Carlos Capataz',
      managerPhone: '11 5555-2020',
      validFrom: today,
      validUntil: addDays(today, 60),
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      timeFrom: '00:00',
      timeUntil: '23:59',
      state: 'active',
      closedAt: null,
      closeReason: null,
      workers: [
        { fullName: 'Beto Albañil', insuranceUntil: addDays(today, 30), state: 'valid' },
        { fullName: 'Pocho Pintor', insuranceUntil: addDays(today, -1), state: 'insurance_expired' },
      ],
    });
  });

  test('el conviviente también la ve; el vecino de otra UF, no', async () => {
    const work = await newWork(uf10, { description: 'Pileta' });
    expect(((await mine('cohabA')).body as Body[]).map((w) => w.id)).toContain(work.id);
    expect(((await mine('owner11')).body as Body[]).map((w) => w.id)).not.toContain(work.id);
  });

  test('en una UF alquilada la ve el inquilino, no el propietario', async () => {
    const work = await newWork(ufAlquilada, { description: 'Quincho' });
    expect(((await mine('tenant')).body as Body[]).map((w) => w.id)).toContain(work.id);
    expect(((await mine('landlord')).body as Body[]).map((w) => w.id)).not.toContain(work.id);
  });

  test('una obra terminada se sigue viendo, con el motivo', async () => {
    const work = await newWork(uf11, { description: 'Techo' });
    await api()
      .post(`${base()}/works/${work.id}/close`)
      .set(as('adminA'))
      .send({ reason: 'Terminó antes de lo previsto' })
      .expect(201);
    const listed = ((await mine('owner11')).body as Body[]).find((w) => w.id === work.id);
    expect(listed).toMatchObject({
      state: 'closed',
      closedAt: expect.any(String),
      closeReason: 'Terminó antes de lo previsto',
    });
  });

  test('primero lo que sigue en curso o por empezar', async () => {
    const states = ((await mine('owner11')).body as Body[]).map((w) => w.state);
    const later = await newWork(uf11, {
      description: 'Cerco',
      validFrom: addDays(today, 10),
      validUntil: addDays(today, 40),
    });
    const after = (await mine('owner11')).body as Body[];
    expect(after[0]).toMatchObject({ id: later.id, state: 'upcoming' });
    expect(after.slice(1).map((w) => w.state)).toEqual(states);
  });

  test('sin obras devuelve la lista vacía', async () => {
    expect((await mine('ownerB', barrioB)).body).toEqual([]);
  });

  test('la guardia y la administración no usan esta ruta', async () => {
    expect((await mine('guardA')).status).toBe(403);
    expect((await mine('adminA')).status).toBe(403);
  });

  test('sin sesión no hay obras', async () => {
    expect((await api().get(`${base()}/works/mine`)).status).toBe(401);
  });
});
