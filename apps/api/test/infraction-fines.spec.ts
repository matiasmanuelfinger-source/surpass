import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Multas del reglamento y reincidencia. La administración fija cuánto es la multa de cada tipo de
 * infracción. Cada acta dice cuántas veces la misma UF ya fue sancionada por lo mismo en el último
 * año (reincidencia) y sugiere la multa: el monto del reglamento por la vez que es (la segunda, el
 * doble). La administración decide el monto igual: la sugerencia no se impone.
 */
describe('multas del reglamento y reincidencia', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let otro: string;
  let uf1: string;
  let uf2: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (b = barrio) => `/communities/${b}/infractions`;
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  type Body = Record<string, unknown>;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const report = async (lotId: string, category: string, days: number) => {
    const res = await api()
      .post(base())
      .set(as('admin'))
      .send({ lotId, category, occurredAt: daysAgo(days), description: 'Lo vio la guardia' });
    expect(res.status).toBe(201);
    return res.body as Body & { id: string };
  };
  /** Un acta vieja, cargada directo en la base: por la API solo se cargan las recientes. */
  const old = async (lotId: string, category: string, days: number) => {
    const [row] = await sql(
      `insert into infractions (community_id, lot_id, category, occurred_at, description, reported_by, reported_by_name)
       values ($1, $2, $3, now() - make_interval(days => $4), 'Vieja', $5, 'Ada') returning id`,
      [barrio, lotId, category, days, users.admin.id],
    );
    return row;
  };
  const decide = (id: string, outcome: string, fineAmount: number | null = null) =>
    api()
      .post(`${base()}/${id}/decision`)
      .set(as('admin'))
      .send({ outcome, fineAmount, reason: 'Según el reglamento' })
      .expect(201);
  const detail = async (who: string, id: string) =>
    (await api().get(`${base()}/${id}`).set(as(who)).expect(200)).body as Body;
  const schedule = (who: string, b = barrio) => api().get(`${base(b)}/fine-schedule`).set(as(who));
  const save = (who: string, amounts: Body, b = barrio) =>
    api().put(`${base(b)}/fine-schedule`).set(as(who)).send({ amounts });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio del Reglamento' });
    otro = await createCommunity(db);
    Object.assign(users, {
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
      staff: await createUser(db, { role: 'community_staff', communityId: barrio }),
      chief: await createUser(db, { role: 'security_chief', communityId: barrio }),
      owner: await createUser(db, { role: 'owner', communityId: barrio }),
      adminOtro: await createUser(db, { role: 'community_admin', communityId: otro }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    [{ id: uf1 }] = await sql("insert into lots (community_id, code) values ($1, '1') returning id", [barrio]);
    [{ id: uf2 }] = await sql("insert into lots (community_id, code) values ($1, '2') returning id", [barrio]);
    const [person] = await sql('insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
      barrio,
      'Olga Dueña',
      users.owner.id,
    ]);
    await sql(`insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')`, [
      barrio,
      uf1,
      person.id,
    ]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el reglamento de multas', () => {
    test('de fábrica no hay montos', async () => {
      const res = await schedule('admin').expect(200);
      expect(res.body.amounts).toEqual({
        noise: null,
        speeding: null,
        pets: null,
        works: null,
        waste: null,
        parking: null,
        other: null,
      });
    });

    test('la administración fija el monto de cada tipo y queda auditado con lo que cambió', async () => {
      const res = await save('admin', { noise: 50000, speeding: 80000.5 }).expect(200);
      expect(res.body.amounts).toMatchObject({ noise: 50000, speeding: 80000.5, pets: null });
      expect((await schedule('staff').expect(200)).body.amounts.noise).toBe(50000);
      const [audit] = await sql<{ detail: Body }>(
        `select detail from audit_log where action = 'infraction.fine_schedule' order by id desc limit 1`,
      );
      expect(audit.detail).toEqual({
        changed: { fine_noise: { from: null, to: 50000 }, fine_speeding: { from: null, to: 80000.5 } },
      });
    });

    test('lo que no se manda queda como estaba; null lo borra', async () => {
      await save('admin', { pets: 10000 }).expect(200);
      const res = await save('admin', { pets: null }).expect(200);
      expect(res.body.amounts).toMatchObject({ noise: 50000, pets: null });
    });

    test.each([[{ noise: 0 }], [{ noise: -5 }], [{ noise: 200_000_000 }], [{ noise: 10.555 }], [{ volar: 100 }]])(
      'rechaza un monto mal puesto: %j',
      async (amounts) => {
        await save('admin', amounts).expect(400);
      },
    );

    test('solo quien resuelve actas lo cambia; quien las ve, lo lee', async () => {
      await save('staff', { noise: 1 }).expect(403);
      await save('chief', { noise: 1 }).expect(403);
      await schedule('chief').expect(200);
      await schedule('owner').expect(403);
      await schedule('adminOtro').expect(403);
    });
  });

  describe('reincidencia', () => {
    test('la primera vez sugiere el monto del reglamento', async () => {
      const acta = await report(uf2, 'noise', 1);
      expect(acta).toMatchObject({ priorCount: 0, suggestedFine: 50000 });
    });

    test('cuenta las sanciones de la misma UF por lo mismo en el último año y multiplica', async () => {
      const first = await old(uf1, 'speeding', 200);
      await decide(first.id, 'fined', 80000.5);
      const second = await old(uf1, 'speeding', 100);
      await decide(second.id, 'warning');
      // Anulada, de otro tipo, de otra UF o de hace más de un año: no cuentan.
      const dismissed = await old(uf1, 'speeding', 50);
      await decide(dismissed.id, 'dismissed');
      await decide((await old(uf1, 'noise', 40)).id, 'fined', 50000);
      await decide((await old(uf2, 'speeding', 30)).id, 'fined', 80000.5);
      await decide((await old(uf1, 'speeding', 400)).id, 'fined', 80000.5);
      // Una sin resolver tampoco cuenta todavía.
      await report(uf1, 'speeding', 20);

      const third = await report(uf1, 'speeding', 1);
      expect(third).toMatchObject({ priorCount: 2, suggestedFine: 240001.5 });
      expect(await detail('admin', third.id)).toMatchObject({ priorCount: 2, suggestedFine: 240001.5 });
      // Cada acta cuenta el año antes de ella: la primera ve solo la de hace 400 días.
      expect(await detail('admin', first.id)).toMatchObject({ priorCount: 1 });
    });

    test('sin monto en el reglamento, dice la reincidencia y no sugiere multa', async () => {
      const acta = await report(uf1, 'waste', 1);
      expect(acta).toMatchObject({ priorCount: 0, suggestedFine: null });
    });

    test('el vecino no ve la multa sugerida ni la cuenta de reincidencia', async () => {
      const acta = await report(uf1, 'noise', 2);
      const seen = await detail('owner', acta.id);
      expect(seen).not.toHaveProperty('suggestedFine');
      expect(seen).not.toHaveProperty('priorCount');
      const mine = (await api().get(`${base()}/mine`).set(as('owner')).expect(200)).body as Body[];
      expect(mine.length).toBeGreaterThan(0);
      for (const row of mine) expect(row).not.toHaveProperty('suggestedFine');
    });

    test('la lista de la administración trae la sugerencia', async () => {
      const list = (await api().get(base()).set(as('staff')).expect(200)).body as Body[];
      expect(list.every((row) => 'suggestedFine' in row && 'priorCount' in row)).toBe(true);
    });
  });
});
