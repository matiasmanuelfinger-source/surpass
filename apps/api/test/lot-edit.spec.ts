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
 * Corregir y dar de baja una UF entera. La UF no se borra: queda en la historia con su fecha y
 * su motivo, y se reactiva. Dada de baja no se le carga nada nuevo y deja de ofrecerse.
 */
describe('corregir y dar de baja una UF', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const post = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/${path}`)
      .set(as(who))
      .send(body);
  const get = (who: string, path: string, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/${path}`)
      .set(as(who));
  let seq = 0;
  const dni = () => String(60_000_000 + ((Date.now() + seq++ * 7919) % 9_000_000)).slice(0, 8);

  const newLot = async (body: Body = {}, barrio = barrioA) =>
    (await post(barrio === barrioA ? 'staffA' : 'staffB', 'lots', { code: unique('U'), ...body }, barrio).expect(201))
      .body as Body & { id: string };
  /** Obra que rige desde hoy por 90 días. */
  const work = (lotId: string): Body => ({
    lotId,
    description: 'Pileta',
    contractor: 'Piletas del Sur',
    managerName: 'Carlos Capataz',
    managerPhone: '11 5555-2020',
    validFrom: localToday(),
    validUntil: addDays(localToday(), 90),
    weekdays: [1, 2, 3, 4, 5],
    timeFrom: '08:00',
    timeUntil: '17:00',
  });
  const lot = async (id: string) => (await get('staffA', `lots/${id}`).expect(200)).body as Body;
  const retire = (lotId: string, body: Body = { reason: 'Se unió con la UF vecina' }, who = 'staffA') =>
    post(who, `lots/${lotId}/retire`, body);
  const reactivate = (lotId: string, who = 'staffA') => post(who, `lots/${lotId}/reactivate`);
  const newPerson = async () =>
    (await post('staffA', 'persons', { fullName: 'Rosa Ruiz', documentNumber: dni() }).expect(201)).body as {
      id: string;
    };
  const audit = async (action: string, entityId: string) =>
    db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ actor_user_id: string; detail: Body }>(
        'select actor_user_id, detail from audit_log where action = $1 and entity_id = $2 order by id',
        [action, entityId],
      );
      return rows;
    });
  const retiredLot = async () => {
    const created = await newLot();
    await retire(created.id).expect(200);
    return created;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      staffB: await createUser(db, { role: 'community_staff', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gateId = await createGate(db, barrioA, unique('Acceso'));
    const guardPost = await post('adminA', `gates/${gateId}/posts`, { name: 'Puesto 1' }).expect(201);
    await post('guardA', 'shifts', { guardPostId: guardPost.body.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('corregir', () => {
    test('cambia solo lo que se manda: la manzana y las notas quedan como estaban', async () => {
      const created = await newLot({ block: 'Manzana 4', status: 'vacant', notes: 'Lote esquina' });
      const code = unique('U');
      const res = await api().patch(`${base()}/lots/${created.id}`).set(as('staffA')).send({ code });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ code, block: 'Manzana 4', status: 'vacant', notes: 'Lote esquina' });
      expect(await lot(created.id)).toMatchObject({ code, block: 'Manzana 4', notes: 'Lote esquina' });
    });

    test('borra la manzana o las notas si se mandan vacías', async () => {
      const created = await newLot({ block: 'Manzana 4', notes: 'Lote esquina' });
      const res = await api().patch(`${base()}/lots/${created.id}`).set(as('staffA')).send({ block: '', notes: null });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ code: created.code, block: null, notes: null });
    });

    test('sin nada para cambiar no hace nada y lo dice', async () => {
      const created = await newLot();
      const res = await api().patch(`${base()}/lots/${created.id}`).set(as('staffA')).send({});
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Indicá al menos un dato para cambiar');
    });

    test('no deja repetir el número de otra UF', async () => {
      const one = await newLot();
      const two = await newLot();
      const res = await api().patch(`${base()}/lots/${two.id}`).set(as('staffA')).send({ code: one.code });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ya existe una UF con ese código');
    });

    test('queda en la auditoría qué campos cambió, de cuál a cuál número', async () => {
      const created = await newLot({ block: 'Manzana 4' });
      const code = unique('U');
      await api().patch(`${base()}/lots/${created.id}`).set(as('staffA')).send({ code, notes: 'Esquina' }).expect(200);
      const [entry] = await audit('lot.update', created.id);
      expect(entry.actor_user_id).toBe(users.staffA.id);
      expect(entry.detail).toEqual({ code, previousCode: created.code, changed: ['code', 'notes'] });
    });

    test('la guardia y un residente no corrigen una UF', async () => {
      const created = await newLot();
      for (const who of ['guardA', 'ownerA']) {
        expect((await api().patch(`${base()}/lots/${created.id}`).set(as(who)).send({ notes: 'x' })).status).toBe(403);
      }
    });
  });

  describe('dar de baja y reactivar', () => {
    test('una UF sin nadie vigente se da de baja con motivo y queda con su fecha', async () => {
      const created = await newLot();
      const res = await retire(created.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: created.id,
        retiredAt: expect.any(String),
        retiredReason: 'Se unió con la UF vecina',
      });
      expect(await lot(created.id)).toMatchObject({
        retiredAt: expect.any(String),
        retiredReason: 'Se unió con la UF vecina',
      });
      const listed = (await get('staffA', 'lots').expect(200)).body as { id: string; retiredAt: string | null }[];
      expect(listed.find((l) => l.id === created.id)?.retiredAt).toEqual(expect.any(String));
      const [entry] = await audit('lot.retire', created.id);
      expect(entry.detail).toEqual({ code: created.code, reason: 'Se unió con la UF vecina' });
    });

    test('pide el motivo', async () => {
      const created = await newLot();
      const res = await retire(created.id, { reason: '  ' });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field: 'reason', message: 'Contá por qué se da de baja' }]);
    });

    test('con alguien vigente no se da de baja: hay que quitarlo antes', async () => {
      const created = await newLot();
      const rosa = await newPerson();
      await post('staffA', `lots/${created.id}/residents`, { personId: rosa.id, kind: 'owner' }).expect(201);
      const res = await retire(created.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'La UF tiene 1 persona vigente. Quitala del padrón de la UF antes de darla de baja.',
      );
    });

    test('un vínculo vencido no frena la baja', async () => {
      const created = await newLot();
      const rosa = await newPerson();
      await post('staffA', `lots/${created.id}/residents`, {
        personId: rosa.id,
        kind: 'tenant',
        validFrom: '2020-01-01',
        validUntil: '2020-12-31',
      }).expect(201);
      expect((await retire(created.id)).status).toBe(200);
    });

    test('con saldo de expensas no se da de baja', async () => {
      const created = await newLot();
      await post('adminA', 'fees/payments', {
        lotId: created.id,
        amount: 1000,
        method: 'cash',
        paidOn: '2026-01-08',
      }).expect(201);
      const res = await retire(created.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('La UF tiene saldo de expensas. Dejala en cero antes de darla de baja.');
    });

    test('con una obra en curso o por empezar no se da de baja', async () => {
      const created = await newLot();
      await post('adminA', 'works', work(created.id)).expect(201);
      const res = await retire(created.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('La UF tiene una obra en curso. Dala por terminada antes de darla de baja.');
    });

    test('dos veces no: ya está dada de baja', async () => {
      const created = await retiredLot();
      const res = await retire(created.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('La UF ya está dada de baja');
    });

    test('se reactiva, queda en la auditoría y vuelve a aceptar gente', async () => {
      const created = await retiredLot();
      const res = await reactivate(created.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: created.id, retiredAt: null, retiredReason: null });
      expect((await audit('lot.reactivate', created.id)).map((e) => e.detail)).toEqual([{ code: created.code }]);
      const rosa = await newPerson();
      expect((await post('staffA', `lots/${created.id}/residents`, { personId: rosa.id, kind: 'owner' })).status).toBe(
        201,
      );
    });

    test('reactivar una UF que está en uso no hace falta', async () => {
      const created = await newLot();
      const res = await reactivate(created.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('La UF no está dada de baja');
    });

    test('la guardia y un residente no dan de baja ni reactivan', async () => {
      const created = await newLot();
      for (const who of ['guardA', 'ownerA']) {
        expect((await retire(created.id, undefined, who)).status).toBe(403);
        expect((await reactivate(created.id, who)).status).toBe(403);
      }
    });

    test('una UF de otro barrio no existe', async () => {
      const other = await newLot({}, barrioB);
      expect((await retire(other.id)).status).toBe(404);
      expect((await reactivate(other.id)).status).toBe(404);
    });
  });

  describe('dada de baja no se le carga nada nuevo', () => {
    const RETIRED = 'La UF está dada de baja. Reactivala para cargarle algo nuevo.';

    test('ni personas, ni vehículos, ni mascotas', async () => {
      const created = await retiredLot();
      const rosa = await newPerson();
      const results = [
        await post('staffA', `lots/${created.id}/residents`, { personId: rosa.id, kind: 'owner' }),
        await post('staffA', 'vehicles', { plate: 'AB' + String(100 + (seq++ % 900)) + 'CD', lotId: created.id }),
        await post('staffA', `lots/${created.id}/pets`, { name: 'Toby', species: 'Perro' }),
      ];
      for (const res of results) {
        expect(res.status).toBe(409);
        expect(res.body.message).toBe(RETIRED);
      }
    });

    test('ni expensas, ni pagos, ni actas, ni obras', async () => {
      const created = await retiredLot();
      const results = [
        await post('adminA', 'fees/periods', {
          period: '2031-01',
          dueDate: '2031-01-10',
          items: [{ lotId: created.id, amount: 1000 }],
        }),
        await post('adminA', 'fees/payments', {
          lotId: created.id,
          amount: 1000,
          method: 'cash',
          paidOn: '2026-01-08',
        }),
        await post('adminA', 'infractions', {
          lotId: created.id,
          occurredAt: new Date(Date.now() - 60_000).toISOString(),
          category: 'noise',
          description: 'Música fuerte',
          place: 'Frente a la UF',
        }),
        await post('adminA', 'works', work(created.id)),
      ];
      for (const res of results) {
        expect(res.status).toBe(409);
        expect(res.body.message).toBe(RETIRED);
      }
    });

    test('la guardia no registra ingresos, consultas ni paquetes para ella', async () => {
      const created = await retiredLot();
      const visitor = { fullName: 'Visita ' + unique('v'), documentNumber: dni() };
      const results = [
        await post('guardA', 'movements/entries', {
          visitor,
          lotId: created.id,
          approval: { answeredByPersonId: '00000000-0000-4000-8000-000000000000' },
        }),
        await post('guardA', 'consultation-requests', { visitor, lotId: created.id }),
        await post('guardA', 'parcels', { lotId: created.id, recipientName: 'Rosa Ruiz' }),
      ];
      for (const res of results) {
        expect(res.status).toBe(409);
        expect(res.body.message).toBe(RETIRED);
      }
    });

    test('la planilla del padrón no carga gente en una UF dada de baja', async () => {
      const created = await retiredLot();
      const res = await post('staffA', 'registry/import', {
        csv: ['uf;nombre;documento;vinculo', `${created.code};Rosa Ruiz;${dni()};propietario`].join('\n'),
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(`La UF ${created.code} está dada de baja`);
    });
  });

  describe('dada de baja deja de ofrecerse', () => {
    test('el puesto no la encuentra ni la guarda para trabajar sin conexión', async () => {
      const created = await retiredLot();
      const found = await post('guardA', 'guard/lookup', { query: created.code as string }).expect(200);
      expect((found.body.lots as { lotId: string }[]).map((l) => l.lotId)).not.toContain(created.id);
      const pkg = await get('guardA', 'guard/offline-package').expect(200);
      expect((pkg.body.lots as { lotId: string }[]).map((l) => l.lotId)).not.toContain(created.id);
    });

    test('no figura en las expensas ni para labrar un acta', async () => {
      const created = await retiredLot();
      const balances = (await get('adminA', 'fees/lots').expect(200)).body as { lotId: string }[];
      expect(balances.map((l) => l.lotId)).not.toContain(created.id);
      const forActs = (await get('adminA', 'infractions/lots').expect(200)).body as { id: string }[];
      expect(forActs.map((l) => l.id)).not.toContain(created.id);
    });
  });
});
