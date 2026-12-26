import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/**
 * Unir dos UF: cuando alguien compra la UF de al lado y las junta, la que queda se lleva la gente,
 * los vehículos, las mascotas, las invitaciones que siguen vigentes, el saldo de expensas y el
 * coeficiente. La otra no se borra: queda dada de baja, «unida a» la que queda, y su historia
 * (movimientos, actas, cuenta) sigue nombrándola.
 */
describe('unir dos UF', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const post = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
    api().post(`/communities/${barrio}/${path}`).set(as(who)).send(body);
  const get = (who: string, path: string) => api().get(`/communities/${barrioA}/${path}`).set(as(who));
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = [], b = barrioA) =>
    db.withCommunity(b, async (tx) => (await tx.query<R>(text, params)).rows);
  const merge = (keepId: string, absorbedId: string, who = 'staffA') =>
    post(who, `lots/${keepId}/merge`, { absorbedId });

  const newLot = async (share: number | null = null, b = barrioA) => {
    const code = unique('U');
    const [row] = await sql('insert into lots (community_id, code, fee_share) values ($1, $2, $3) returning id', [b, code, share], b);
    return { id: row.id, code };
  };
  const person = async (name: string) =>
    (await sql('insert into persons (community_id, full_name) values ($1, $2) returning id', [barrioA, name]))[0].id;
  const link = async (lotId: string, personId: string, kind: string, extra: Body = {}) =>
    (
      await sql(
        `insert into lot_links (community_id, lot_id, person_id, kind, household_link_id, valid_from, valid_until)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [barrioA, lotId, personId, kind, extra.household ?? null, extra.from ?? null, extra.until ?? null],
      )
    )[0].id;
  /** Dos UF con su propietario cada una. */
  const pair = async () => {
    const keep = await newLot();
    const absorbed = await newLot();
    const keeper = await person('Paula Queda');
    const seller = await person('Sergio Une');
    await link(keep.id, keeper, 'owner');
    await link(absorbed.id, seller, 'owner');
    return { keep, absorbed, keeper, seller };
  };
  /** Un pago adelantado: deja la cuenta con saldo a favor. */
  const prepay = (lotId: string, amount: number) =>
    sql(
      `insert into ledger_entries (community_id, lot_id, kind, amount, concept, method, paid_on, created_by, created_by_name)
       values ($1, $2, 'payment', $3, 'Pago adelantado', 'cash', current_date, $4, 'Ada')`,
      [barrioA, lotId, -amount, users.adminA.id],
    );
  const balanceOf = async (lotId: string) =>
    Number(
      (await sql<{ b: string }>('select coalesce(sum(amount), 0) as b from ledger_entries where lot_id = $1', [lotId]))[0]
        .b,
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      staffB: await createUser(db, { role: 'community_staff', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('lo que pasa a la UF que queda', () => {
    test('la gente, con su grupo familiar, los vehículos y las mascotas', async () => {
      const { keep, absorbed, seller } = await pair();
      const cohab = await person('Clara Conviviente');
      const head = (await sql<{ id: string }>('select id from lot_links where person_id = $1', [seller]))[0].id;
      await link(absorbed.id, cohab, 'cohabitant', { household: head });
      await sql(`insert into vehicles (community_id, lot_id, plate) values ($1, $2, $3)`, [
        barrioA,
        absorbed.id,
        `AB${String(Date.now()).slice(-3)}CD`,
      ]);
      await sql(`insert into pets (community_id, lot_id, name) values ($1, $2, 'Firulais')`, [barrioA, absorbed.id]);

      const res = await merge(keep.id, absorbed.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: keep.id, code: keep.code });

      const detail = (await get('staffA', `lots/${keep.id}`).expect(200)).body;
      const names = detail.residents.map((r: Body) => r.fullName);
      expect(names).toEqual(expect.arrayContaining(['Paula Queda', 'Sergio Une', 'Clara Conviviente']));
      const clara = detail.residents.find((r: Body) => r.fullName === 'Clara Conviviente');
      expect(clara).toMatchObject({ current: true, householdOf: 'Sergio Une' });
      expect(detail.vehicles).toHaveLength(1);
      expect(detail.pets).toHaveLength(1);
    });

    test('la UF unida queda dada de baja, unida a la que queda, y no se reactiva', async () => {
      const { keep, absorbed } = await pair();
      await merge(keep.id, absorbed.id).expect(201);
      const gone = (await get('staffA', `lots/${absorbed.id}`).expect(200)).body;
      expect(gone).toMatchObject({
        mergedInto: keep.id,
        mergedIntoCode: keep.code,
        retiredReason: `Unida a la UF ${keep.code}`,
      });
      expect(gone.retiredAt).not.toBeNull();
      expect(gone.residents).toHaveLength(0);
      const again = await post('staffA', `lots/${absorbed.id}/reactivate`);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe(`La UF se unió a la UF ${keep.code}: no se reactiva.`);
    });

    test('quien estaba en las dos queda una sola vez, y su grupo pasa a su vínculo de la que queda', async () => {
      const { keep, absorbed, keeper } = await pair();
      const second = await link(absorbed.id, keeper, 'owner');
      const kid = await person('Kevin Hijo');
      await link(absorbed.id, kid, 'cohabitant', { household: second });
      await merge(keep.id, absorbed.id).expect(201);
      const links = await sql<{ person_id: string; kind: string; household_link_id: string | null }>(
        'select person_id, kind, household_link_id from lot_links where lot_id = $1',
        [keep.id],
      );
      expect(links.filter((l) => l.person_id === keeper)).toHaveLength(1);
      const [keeperLink] = await sql('select id from lot_links where lot_id = $1 and person_id = $2', [keep.id, keeper]);
      expect(links.find((l) => l.person_id === kid)?.household_link_id).toBe(keeperLink.id);
    });

    test('el saldo de expensas (también a favor) pasa con un movimiento en cada cuenta, y el coeficiente se suma', async () => {
      const keep = await newLot(60);
      const absorbed = await newLot(15);
      await prepay(keep.id, 1000);
      await prepay(absorbed.id, 2500.5);
      await merge(keep.id, absorbed.id).expect(201);
      expect(await balanceOf(absorbed.id)).toBe(0);
      expect(await balanceOf(keep.id)).toBe(-3500.5);
      const moves = await sql<{ lot_id: string; amount: string; concept: string; related_lot_id: string }>(
        `select lot_id, amount, concept, related_lot_id from ledger_entries where kind = 'transfer' and lot_id = any($1::uuid[])`,
        [[keep.id, absorbed.id]],
      );
      expect(moves).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ lot_id: absorbed.id, amount: '2500.50', concept: `Saldo pasado a la UF ${keep.code}` }),
          expect.objectContaining({ lot_id: keep.id, amount: '-2500.50', concept: `Saldo de la UF ${absorbed.code}, unida` }),
        ]),
      );
      // Un pase de saldo no se anula: para corregirlo se carga un movimiento nuevo.
      const [transfer] = await sql(`select id from ledger_entries where kind = 'transfer' and lot_id = $1`, [keep.id]);
      const undo = await post('staffA', `fees/entries/${transfer.id}/reverse`, { reason: 'Me equivoqué' });
      expect(undo.status).toBe(409);
      expect(undo.body.message).toBe('Un pase de saldo entre UF no se anula.');
      const [shares] = await sql<{ fee_share: string }>('select fee_share from lots where id = $1', [keep.id]);
      expect(Number(shares.fee_share)).toBe(75);
      const [old] = await sql<{ fee_share: string | null }>('select fee_share from lots where id = $1', [absorbed.id]);
      expect(old.fee_share).toBeNull();
    });

    test('la que queda suma la superficie de las dos', async () => {
      const { keep, absorbed } = await pair();
      await sql('update lots set area_m2 = 800 where id = $1', [keep.id]);
      await sql('update lots set area_m2 = 450.5 where id = $1', [absorbed.id]);
      await merge(keep.id, absorbed.id).expect(201);
      const [row] = await sql<{ area_m2: string | null }>('select area_m2 from lots where id = $1', [keep.id]);
      expect(Number(row.area_m2)).toBe(1250.5);
      const [old] = await sql<{ area_m2: string | null }>('select area_m2 from lots where id = $1', [absorbed.id]);
      expect(old.area_m2).toBeNull();
    });

    test('sin saldo no anota movimientos de cuenta, y sin coeficientes queda sin coeficiente', async () => {
      const { keep, absorbed } = await pair();
      await merge(keep.id, absorbed.id).expect(201);
      const moves = await sql(`select id from ledger_entries where lot_id = any($1::uuid[])`, [[keep.id, absorbed.id]]);
      expect(moves).toHaveLength(0);
      const [row] = await sql<{ fee_share: string | null }>('select fee_share from lots where id = $1', [keep.id]);
      expect(row.fee_share).toBeNull();
    });

    test('las invitaciones que siguen vigentes pasan y siguen sirviendo; las vencidas y anuladas quedan', async () => {
      const { keep, absorbed, seller } = await pair();
      const invite = async (from: string, until: string | null, revoked = false) =>
        (
          await sql(
            `insert into authorizations (community_id, lot_id, kind, guest_name, valid_from, valid_until, weekdays,
                                         time_from, time_until, created_by_user_id, created_by_person_id, created_by_name,
                                         revoked_at, revoked_by_user_id)
             values ($1, $2, 'permanent', 'Elsa Empleada', $3, $4, '{1,2,3,4,5}', '08:00', '17:00', $5, $6, 'Sergio Une',
                     $7, $8) returning id`,
            [barrioA, absorbed.id, from, until, users.ownerA.id, seller, revoked ? new Date() : null, revoked ? users.ownerA.id : null],
          )
        )[0].id;
      const live = await invite(addDays(localToday(), -30), null);
      const expired = await invite(addDays(localToday(), -30), addDays(localToday(), -1));
      const revoked = await invite(addDays(localToday(), -30), null, true);
      const res = await merge(keep.id, absorbed.id).expect(201);
      const rows = await sql<{ id: string; lot_id: string }>('select id, lot_id from authorizations where id = any($1::uuid[])', [
        [live, expired, revoked],
      ]);
      expect(rows.find((r) => r.id === live)?.lot_id).toBe(keep.id);
      expect(rows.find((r) => r.id === expired)?.lot_id).toBe(absorbed.id);
      expect(rows.find((r) => r.id === revoked)?.lot_id).toBe(absorbed.id);
      expect(res.body).toBeDefined();
      // Quien la creó sigue siendo residente, ahora de la UF que queda: la invitación sigue valiendo.
      const [{ current }] = await sql<{ current: boolean }>(
        `select exists (select 1 from lot_links k where k.person_id = $1 and k.lot_id = $2) as current`,
        [seller, keep.id],
      );
      expect(current).toBe(true);
    });

    test('la historia queda con la UF unida y queda auditado', async () => {
      const { keep, absorbed } = await pair();
      await merge(keep.id, absorbed.id).expect(201);
      const [audit] = await sql<{ actor_user_id: string; detail: Body }>(
        `select actor_user_id, detail from audit_log where action = 'lot.merge' and entity_id = $1`,
        [keep.id],
      );
      expect(audit).toMatchObject({
        actor_user_id: users.staffA.id,
        detail: { code: keep.code, absorbedId: absorbed.id, absorbedCode: absorbed.code, links: 1 },
      });
    });
  });

  describe('cuándo no se une', () => {
    test('la misma UF, una de otro barrio o una que no existe', async () => {
      const { keep } = await pair();
      const same = await merge(keep.id, keep.id);
      expect(same.status).toBe(400);
      expect(same.body.message).toBe('Elegí dos UF distintas.');
      const other = await newLot(null, barrioB);
      await merge(keep.id, other.id).expect(404);
    });

    test('una UF dada de baja no se une ni recibe', async () => {
      const { keep, absorbed } = await pair();
      await sql(`update lots set retired_at = now(), retired_reason = 'Baja' where id = $1`, [absorbed.id]);
      const res = await merge(keep.id, absorbed.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`La UF ${absorbed.code} está dada de baja.`);
    });

    const blockers: [string, (lotId: string, other: { keep: string; seller: string }) => Promise<unknown>, string][] = [
      [
        'alquilada',
        async (lotId) => link(lotId, await person('Tito Inquilino'), 'tenant', { until: addDays(localToday(), 100) }),
        'está alquilada. Una UF no se une mientras rige un alquiler.',
      ],
      [
        'con una emergencia abierta',
        (lotId, { seller }) =>
          sql(
            `insert into emergencies (community_id, lot_id, kind, raised_by, raised_by_person_id, raised_by_name)
             values ($1, $2, 'medical', $3, $4, 'Sergio')`,
            [barrioA, lotId, users.ownerA.id, seller],
          ),
        'tiene una emergencia abierta.',
      ],
      [
        'con una obra por empezar',
        (lotId) =>
          sql(
            `insert into works (community_id, lot_id, description, contractor, valid_from, valid_until, weekdays,
                                time_from, time_until, created_by, created_by_name)
             values ($1, $2, 'Pileta', 'Piletas SA', $3, $4, '{1,2,3,4,5}', '08:00', '17:00', $5, 'Ada')`,
            [barrioA, lotId, addDays(localToday(), 5), addDays(localToday(), 60), users.adminA.id],
          ),
        'tiene una obra en curso o por empezar. Dala por terminada antes de unirla.',
      ],
      [
        'con un evento por venir',
        (lotId, { seller }) =>
          sql(
            `insert into events (community_id, lot_id, title, starts_at, ends_at, created_by_user_id, created_by_person_id,
                                 created_by_name)
             values ($1, $2, 'Cumpleaños', now() + interval '2 days', now() + interval '2 days 4 hours', $3, $4, 'Sergio')`,
            [barrioA, lotId, users.ownerA.id, seller],
          ),
        'tiene un evento por venir. Cancelalo o esperá a que termine antes de unirla.',
      ],
      [
        'con una reserva por venir',
        async (lotId, { seller }) => {
          const [amenity] = await sql(
            `insert into amenities (community_id, name, opens_at, closes_at, created_by)
             values ($1, $2, '08:00', '22:00', $3) returning id`,
            [barrioA, unique('SUM'), users.adminA.id],
          );
          await sql(
            `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, booked_by,
                                           booked_by_person_id, booked_by_name)
             values ($1, $2, $3, date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 2 hours',
                     $4, $5, 'Sergio')`,
            [barrioA, amenity.id, lotId, users.ownerA.id, seller],
          );
        },
        'tiene una reserva por venir. Cancelala antes de unirla.',
      ],
      [
        'con un acta sin resolver',
        (lotId) =>
          sql(
            `insert into infractions (community_id, lot_id, category, occurred_at, description, reported_by, reported_by_name)
             values ($1, $2, 'noise', now() - interval '1 hour', 'Música fuerte', $3, 'Ada')`,
            [barrioA, lotId, users.adminA.id],
          ),
        'tiene un acta sin resolver.',
      ],
      [
        'con un pago informado sin revisar',
        (lotId, { seller }) =>
          sql(
            `insert into payment_reports (community_id, lot_id, person_id, reported_by, reported_by_name, amount, paid_on,
                                          method, file_name, content_type, content)
             values ($1, $2, $3, $4, 'Sergio', 1000, current_date, 'transfer', 'c.pdf', 'application/pdf', '\\x25504446')`,
            [barrioA, lotId, seller, users.ownerA.id],
          ),
        'tiene un pago informado sin revisar.',
      ],
      [
        'con un bloqueo de sector vigente',
        async (lotId) => {
          const [sector] = await sql(
            `insert into sectors (community_id, name, created_by) values ($1, $2, $3) returning id`,
            [barrioA, unique('Gimnasio'), users.adminA.id],
          );
          await sql(
            `insert into sector_blocks (community_id, sector_id, lot_id, reason, created_by, created_by_name)
             values ($1, $2, $3, 'Deuda', $4, 'Ada')`,
            [barrioA, sector.id, lotId, users.adminA.id],
          );
        },
        'tiene un bloqueo de sector vigente. Levantalo antes de unirla.',
      ],
    ];

    test.each(blockers)('no une una UF %s', async (_name, setUp, message) => {
      const { keep, absorbed, seller } = await pair();
      await setUp(absorbed.id, { keep: keep.id, seller });
      const res = await merge(keep.id, absorbed.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`La UF ${absorbed.code} ${message}`);
      // No se movió nada.
      expect((await sql('select id from lot_links where lot_id = $1', [absorbed.id])).length).toBeGreaterThan(0);
    });

    test('tampoco si la que queda está alquilada', async () => {
      const { keep, absorbed } = await pair();
      await link(keep.id, await person('Tina Inquilina'), 'tenant');
      const res = await merge(keep.id, absorbed.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`La UF ${keep.code} está alquilada. Una UF no se une mientras rige un alquiler.`);
    });
  });

  test('une quien maneja el padrón; la seguridad, la guardia y los vecinos no', async () => {
    for (const who of ['chiefA', 'guardA', 'ownerA']) {
      const { keep, absorbed } = await pair();
      await merge(keep.id, absorbed.id, who).expect(403);
    }
    const { keep, absorbed } = await pair();
    await merge(keep.id, absorbed.id, 'adminA').expect(201);
  });
});
