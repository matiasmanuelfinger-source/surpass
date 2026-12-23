import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

/**
 * Reporte del toque de queda: quién se quedó pasada la hora que le tocaba al entrar, salió tarde o
 * sigue adentro. La hora quedó fija en `movements.curfew_at` al registrar el ingreso.
 */
describe('reporte del toque de queda', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let shift: string;
  let post: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const lots: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const path = (barrio = barrioA) => `/communities/${barrio}/reports/curfew`;
  const get = (who: string, query: Record<string, string> = {}, barrio = barrioA) =>
    api().get(path(barrio)).query(query).set(as(who));
  const exported = (who: string, query: Record<string, string> = {}) =>
    api().get(`${path()}/export`).query(query).set(as(who)).buffer(true);
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const APRIL = { from: '2021-04-01', to: '2021-04-30' };

  /** Un ingreso con su toque de queda y, si se da, su salida. Horas en UTC: Argentina está tres atrás. */
  const stay = async (s: {
    fullName: string;
    enteredAt: string;
    curfewAt: string | null;
    exitedAt?: string;
    lot?: string;
    category?: string;
    voided?: boolean;
  }) => {
    const [entry] = await sql(
      barrioA,
      `with nuevo as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                              method, category, full_name, document_number, lot_id, basis, curfew_at)
       select id, id, $1, 'entry', $2::timestamptz, $3, $4, $5, 'manual', $6, $7, '30111222', $8, 'registry', $9
         from nuevo returning id`,
      [barrioA, s.enteredAt, shift, post, users.gabi.id, s.category ?? 'visit', s.fullName, lots[s.lot ?? '12'], s.curfewAt],
    );
    if (s.voided) {
      await sql(
        barrioA,
        `insert into movements (origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, lot_id, basis, curfew_at, corrects_movement_id,
                                correction_reason, corrected_by_user_id, voided)
         select origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id, method,
                category, full_name, lot_id, basis, curfew_at, id, 'Cargado por error', $2, true
           from movements where id = $1`,
        [entry.id, users.adminA.id],
      );
    }
    if (s.exitedAt) {
      await sql(
        barrioA,
        `with nuevo as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, lot_id, entry_origin_id)
         select id, id, $1, 'exit', $2::timestamptz, $3, $4, $5, 'manual', $6, $7, $8, $9 from nuevo`,
        [barrioA, s.exitedAt, shift, post, users.gabi.id, s.category ?? 'visit', s.fullName, lots[s.lot ?? '12'], entry.id],
      );
    }
    return entry.id;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      gabi: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [{ id: post }] = await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioA,
      gate,
      'Puesto Norte',
    ]);
    for (const code of ['12', '15']) {
      [{ id: lots[code] }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
        barrioA,
        code,
      ]);
    }
    [{ id: shift }] = await sql(
      barrioA,
      `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
       values ($1, $2, $3, '2021-04-01T03:00:00Z', '2021-05-01T03:00:00Z') returning id`,
      [barrioA, post, users.gabi.id],
    );

    // Toque de queda a las 22 (01:00 UTC del día siguiente).
    await stay({ fullName: 'Carla Tarde', enteredAt: '2021-04-05T20:00:00Z', curfewAt: '2021-04-06T01:00:00Z', exitedAt: '2021-04-06T02:30:00Z' });
    await stay({ fullName: 'Pablo Puntual', enteredAt: '2021-04-05T20:00:00Z', curfewAt: '2021-04-06T01:00:00Z', exitedAt: '2021-04-06T00:30:00Z' });
    await stay({ fullName: 'Sofía Sin Toque', enteredAt: '2021-04-05T20:00:00Z', curfewAt: null, exitedAt: '2021-04-06T05:00:00Z' });
    await stay({ fullName: 'Quintín Quedado', enteredAt: '2021-04-07T21:00:00Z', curfewAt: '2021-04-08T02:00:00Z', lot: '15', category: 'provider' });
    await stay({ fullName: 'Ana Anulada', enteredAt: '2021-04-07T21:00:00Z', curfewAt: '2021-04-08T01:00:00Z', voided: true });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  type Row = { fullName: string; exitedAt: string | null; minutesPast: number; curfewAt: string };

  test('trae a quien salió después del toque de queda y a quien sigue adentro, lo más nuevo primero', async () => {
    const res = await get('adminA', APRIL).expect(200);
    expect(res.body.curfew.map((r: Row) => r.fullName)).toEqual(['Quintín Quedado', 'Carla Tarde']);
    expect(res.body.total).toBe(2);
  });

  test('dice a qué hora le tocaba, cuándo salió y cuántos minutos se quedó de más', async () => {
    const { body } = await get('adminA', APRIL);
    const carla = body.curfew.find((r: Row) => r.fullName === 'Carla Tarde');
    expect(carla).toMatchObject({
      category: 'visit',
      lotCode: '12',
      documentNumber: '30111222',
      enteredAt: '2021-04-05T20:00:00.000Z',
      curfewAt: '2021-04-06T01:00:00.000Z',
      exitedAt: '2021-04-06T02:30:00.000Z',
      minutesPast: 90,
      guardPostName: 'Puesto Norte',
    });
    const quintin = body.curfew.find((r: Row) => r.fullName === 'Quintín Quedado');
    expect(quintin.exitedAt).toBeNull();
    expect(quintin.minutesPast).toBeGreaterThan(60 * 24 * 365);
  });

  test('no trae a quien salió a tiempo, a quien no tenía toque de queda ni un ingreso anulado', async () => {
    const names = (await get('adminA', APRIL)).body.curfew.map((r: Row) => r.fullName);
    expect(names).not.toContain('Pablo Puntual');
    expect(names).not.toContain('Sofía Sin Toque');
    expect(names).not.toContain('Ana Anulada');
  });

  test('filtra por UF y por período', async () => {
    expect((await get('adminA', { ...APRIL, lot: '15' })).body.curfew.map((r: Row) => r.fullName)).toEqual(['Quintín Quedado']);
    expect((await get('adminA', { from: '2021-04-05', to: '2021-04-06' })).body.total).toBe(1);
  });

  test('la planilla trae una línea por persona y queda en la auditoría', async () => {
    const res = await exported('adminA', { ...APRIL, lot: '12' }).expect(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="toque-de-queda_2021-04-01_a_2021-04-30.csv"');
    const lines = res.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines).toEqual([
      'Ingreso;Hora;Toque de queda;Salida;Hora de salida;Tipo;Nombre;Documento;UF;Minutos de más;Puesto',
      '05/04/2021;17:00;22:00;05/04/2021;23:30;Visita;Carla Tarde;30111222;12;90;Puesto Norte',
    ]);
    const audit = await sql<{ detail: Record<string, unknown> }>(
      barrioA,
      `select detail from audit_log where action = 'report.export' and detail->>'report' = 'curfew'`,
    );
    expect(audit).toEqual([
      { detail: { report: 'curfew', from: '2021-04-01', to: '2021-04-30', filters: { lot: '12' }, rows: 1 } },
    ]);
  });

  test('quien sigue adentro figura así en la planilla', async () => {
    const lines = (await exported('chiefA', { ...APRIL, lot: '15' })).text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines[1]).toMatch(/^07\/04\/2021;18:00;23:00;Sigue adentro;;Proveedor;Quintín Quedado;/);
  });

  test.each(['adminA', 'staffA', 'chiefA'])('%s, que ve todo el barrio, lo saca', async (who) => {
    expect((await get(who, APRIL)).status).toBe(200);
    expect((await exported(who, APRIL)).status).toBe(200);
  });

  test.each(['gabi', 'supervisorA', 'ownerA', 'adminB'])('%s no lo saca', async (who) => {
    expect((await get(who, APRIL)).status).toBe(403);
    expect((await exported(who, APRIL)).status).toBe(403);
  });

  test('otro barrio no ve nada de este', async () => {
    expect((await get('adminB', APRIL, barrioB)).body).toEqual({ curfew: [], total: 0 });
  });

  test('los totales cuentan por día de ingreso a quien pasó el toque de queda', async () => {
    const res = await api()
      .get(`/communities/${barrioA}/reports/totals`)
      .query({ from: '2021-04-05', to: '2021-04-08' })
      .set(as('adminA'))
      .expect(200);
    expect(res.body.days.map((d: { day: string; curfew: number }) => [d.day, d.curfew])).toEqual([
      ['2021-04-05', 1],
      ['2021-04-06', 0],
      ['2021-04-07', 1],
      ['2021-04-08', 0],
    ]);
    expect(res.body.total.curfew).toBe(2);
    const csv = await api()
      .get(`/communities/${barrioA}/reports/totals/export`)
      .query({ from: '2021-04-05', to: '2021-04-05' })
      .set(as('adminA'))
      .buffer(true)
      .expect(200);
    const lines = csv.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines[0]).toBe('Día;Ingresos;Egresos;Rechazos;Frenados por bloqueo;Permanencias excedidas;Pasaron el toque de queda');
    expect(lines[1]).toMatch(/^05\/04\/2021;.*;1$/);
  });

  test('rechaza un período al revés', async () => {
    const res = await get('adminA', { from: '2021-04-10', to: '2021-04-01' }).expect(400);
    expect(res.body.errors).toEqual([{ field: 'to', message: 'El período está al revés' }]);
  });
});
