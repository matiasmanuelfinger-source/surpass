import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/**
 * «Adentro ahora» en planilla (para una evacuación o un control) y el historial de visitas de una
 * persona o de una patente: cuántas veces vino, cuándo, a qué UF y cuántas veces la rechazaron.
 */
describe('planilla de adentro ahora e historial de visitas', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let shiftId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(41_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async (code = unique('H')) =>
    (await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, code]))[0].id;
  const newPerson = async (fullName: string, documentNumber = dni()) =>
    (
      await sql(barrioA, 'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id', [
        barrioA,
        fullName,
        documentNumber,
      ])
    )[0].id;
  const link = (lotId: string, personId: string, kind: string) =>
    sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      lotId,
      personId,
      kind,
    ]);
  const enter = async (body: Record<string, unknown>) =>
    (await api().post(`${base()}/movements/entries`).set(as('guardA')).send(body).expect(201)).body as { id: string };
  const leave = (entryId: string) =>
    api().post(`${base()}/movements/exits`).set(as('guardA')).send({ entryId }).expect(201);
  const csvLines = (text: string) => text.replace(/^\uFEFF/, '').split('\r\n').filter((line) => line !== '');

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso Historial');
    const [post] = await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioA,
      gate,
      'Puesto Historial',
    ]);
    shiftId = (await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.id }).expect(201)).body.id;
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('planilla de quienes están adentro', () => {
    test('trae a quien está adentro, con su UF, cómo llegó y si pasó su permanencia, y se audita', async () => {
      const lotId = await newLot('PL-7');
      const worker = await newPerson('Marta Planilla', '33444555');
      await link(lotId, worker, 'employee');
      const inside = await enter({ personId: worker, lotId, plate: 'AA111BB', vehicle: 'Renault Kangoo blanca' });
      const walker = await newPerson('Pedro Sale Antes');
      await link(lotId, walker, 'employee');
      const gone = await enter({ personId: walker, lotId });
      await leave(gone.id);

      const res = await api().get(`${base()}/movements/inside/export`).set(as('adminA')).expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/attachment; filename="adentro_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.csv"/);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const lines = csvLines(res.text);
      expect(lines[0]).toBe(
        'Fecha;Hora;Tipo;Nombre;Documento;UF;Patente;Vehículo;Acompañantes;Lleva (minutos);Máximo (minutos);Pasó su permanencia;Toque de queda;Pasó el toque de queda',
      );
      const row = lines.find((line) => line.includes('Marta Planilla'));
      expect(row).toBeDefined();
      expect(row!.split(';').slice(2, 9)).toEqual(['Empleado', 'Marta Planilla', '33444555', 'PL-7', 'AA111BB', 'Renault Kangoo blanca', '0']);
      expect(row!.split(';')[11]).toBe('No');
      expect(lines.some((line) => line.includes('Pedro Sale Antes'))).toBe(false);

      const [audit] = await sql<{ detail: Record<string, unknown> }>(
        barrioA,
        `select detail from audit_log where action = 'report.export' and actor_user_id = $1 order by id desc limit 1`,
        [users.adminA.id],
      );
      expect(audit.detail).toEqual({ report: 'inside', rows: lines.length - 1 });
      await leave(inside.id);
    });

    test('la guardia de turno y el jefe de seguridad también la bajan; un vecino no', async () => {
      await api().get(`${base()}/movements/inside/export`).set(as('guardA')).expect(200);
      await api().get(`${base()}/movements/inside/export`).set(as('chiefA')).expect(200);
      await api().get(`${base()}/movements/inside/export`).set(as('ownerA')).expect(403);
    });

    test('la administración de otro barrio no la ve', async () => {
      await api().get(`${base()}/movements/inside/export`).set(as('adminB')).expect(403);
    });
  });

  describe('historial de visitas', () => {
    let document: string;
    let lotA: string;
    let lotB: string;

    beforeAll(async () => {
      document = dni();
      lotA = await newLot('HI-1');
      lotB = await newLot('HI-2');
      const person = await newPerson('Gisela Frecuente', document);
      await link(lotA, person, 'provider');
      await link(lotB, person, 'provider');
      const first = await enter({ personId: person, lotId: lotA, plate: 'AC222DD' });
      await leave(first.id);
      const second = await enter({ personId: person, lotId: lotB });
      await leave(second.id);
      const third = await enter({ personId: person, lotId: lotA, plate: 'AC222DD' });
      await leave(third.id);
      // Una vez la rechazaron en la consulta.
      const olga = await newPerson('Olga Propietaria');
      await link(lotB, olga, 'owner');
      await sql(
        barrioA,
        `insert into consultations (community_id, lot_id, visitor_name, visitor_document, channel, outcome,
                                    answered_by_person_id, answered_by_name, shift_id, guard_user_id)
         values ($1, $2, 'Gisela Frecuente', $3, 'phone', 'rejected', $6, 'Olga Propietaria', $4, $5)`,
        [barrioA, lotB, document, shiftId, users.guardA.id, olga],
      );
    });

    test('por documento: cuántas veces vino, cuándo, a qué UF y cuántas la rechazaron', async () => {
      const res = await api()
        .get(`${base()}/movements/history`)
        .query({ document: document.replace(/(\d{2})(\d{3})(\d{3})/, '$1.$2.$3') })
        .set(as('adminA'))
        .expect(200);
      expect(res.body).toMatchObject({
        fullName: 'Gisela Frecuente',
        documentNumber: document,
        entries: 3,
        rejections: 1,
        lots: [
          { lotCode: 'HI-1', entries: 2 },
          { lotCode: 'HI-2', entries: 1 },
        ],
        plates: ['AC222DD'],
      });
      expect(new Date(res.body.firstAt) <= new Date(res.body.lastAt)).toBe(true);
      expect(res.body.movements).toHaveLength(6);
      expect(res.body.movements[0]).toMatchObject({ direction: 'exit', fullName: 'Gisela Frecuente', lotCode: 'HI-1' });
      expect(res.body.rejected).toEqual([expect.objectContaining({ lotCode: 'HI-2', answeredBy: 'Olga Propietaria' })]);
    });

    test('por patente: quienes vinieron en ese vehículo', async () => {
      const res = await api().get(`${base()}/movements/history`).query({ plate: 'ac 222 dd' }).set(as('chiefA')).expect(200);
      expect(res.body).toMatchObject({ plate: 'AC222DD', entries: 2, fullName: 'Gisela Frecuente', rejections: 0 });
      expect(res.body.movements.every((m: { plate: string | null }) => m.plate === 'AC222DD')).toBe(true);
    });

    test('alguien que nunca vino devuelve el historial vacío', async () => {
      const res = await api().get(`${base()}/movements/history`).query({ document: '9999999' }).set(as('adminA')).expect(200);
      expect(res.body).toMatchObject({ entries: 0, rejections: 0, lots: [], movements: [], fullName: null, firstAt: null });
    });

    test('pide un documento o una patente, uno de los dos', async () => {
      const none = await api().get(`${base()}/movements/history`).set(as('adminA')).expect(400);
      expect(JSON.stringify(none.body.errors)).toMatch(/Escribí el documento o la patente/);
      const both = await api()
        .get(`${base()}/movements/history`)
        .query({ document, plate: 'AC222DD' })
        .set(as('adminA'))
        .expect(400);
      expect(JSON.stringify(both.body.errors)).toMatch(/Escribí el documento o la patente/);
    });

    test('solo lo ve quien ve todos los movimientos del barrio', async () => {
      await api().get(`${base()}/movements/history`).query({ document }).set(as('guardA')).expect(403);
      await api().get(`${base()}/movements/history`).query({ document }).set(as('ownerA')).expect(403);
      await api().get(`${base()}/movements/history`).query({ document }).set(as('adminB')).expect(403);
    });

    test('otro barrio no ve las visitas de este aunque pregunte por el mismo documento', async () => {
      const adminOther = await createUser(db, { role: 'community_admin', communityId: barrioB });
      const token = await login(app, adminOther);
      const res = await api()
        .get(`${base(barrioB)}/movements/history`)
        .query({ document })
        .set({ Authorization: `Bearer ${token}` })
        .expect(200);
      expect(res.body.entries).toBe(0);
    });
  });
});
