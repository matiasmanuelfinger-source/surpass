import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

/**
 * Reportes de rechazos, permanencias excedidas y totales. Todo se carga en abril de 2021, un
 * período viejo, para que lo que pase "ahora" no se mezcle.
 */
describe('reportes de rechazos, permanencias y totales', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const lots: Record<string, string> = {};
  const posts: Record<string, string> = {};
  const shifts: Record<string, string> = {};
  let owner12: string;
  let block: string;

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const path = (report: string, barrio = barrioA) => `/communities/${barrio}/reports/${report}`;
  const get = (report: string, who: string, query: Record<string, string> = {}, barrio = barrioA) =>
    api().get(path(report, barrio)).query(query).set(as(who));
  const exported = (report: string, who: string, query: Record<string, string> = {}) =>
    api()
      .get(`${path(report)}/export`)
      .query(query)
      .set(as(who))
      .buffer(true);
  const linesOf = (res: { text: string }) =>
    res.text
      .replace(/^\uFEFF/, '')
      .trimEnd()
      .split('\r\n');
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const APRIL = { from: '2021-04-01', to: '2021-04-30' };

  interface Stored {
    at: string;
    fullName: string;
    lot?: string;
    post?: string;
    direction?: 'entry' | 'exit';
    category?: string;
    document?: string | null;
    maxStay?: number | null;
    entryOrigin?: string;
  }
  const stored = async (m: Stored, barrio = barrioA) => {
    const post = m.post ?? 'norte';
    const direction = m.direction ?? 'entry';
    return (
      await sql(
        barrio,
        `with nuevo as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, document_number, lot_id, basis, max_stay_minutes, entry_origin_id)
         select id, id, $1, $2, $3::timestamptz, $4, $5, $6, 'manual', $7, $8, $9, $10, $11, $12, $13 from nuevo returning id`,
        [
          barrio,
          direction,
          m.at,
          shifts[post],
          posts[post],
          users.gabi.id,
          m.category ?? 'visit',
          m.fullName,
          m.document ?? null,
          lots[m.lot ?? '12'],
          direction === 'entry' ? 'registry' : null,
          direction === 'entry' ? (m.maxStay ?? null) : null,
          m.entryOrigin ?? null,
        ],
      )
    )[0].id;
  };
  /** Corrección: un registro nuevo que apunta al original, con otra hora o anulado. */
  const corrected = async (originalId: string, change: { at?: string; voided?: boolean }) =>
    (
      await sql(
        barrioA,
        `insert into movements (origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id, method,
                                category, full_name, document_number, lot_id, basis, max_stay_minutes, entry_origin_id,
                                corrects_movement_id, correction_reason, corrected_by_user_id, voided)
         select origin_id, community_id, direction, coalesce($2::timestamptz, occurred_at), shift_id, guard_post_id,
                guard_user_id, method, category, full_name, document_number, lot_id, basis, max_stay_minutes,
                entry_origin_id, id, 'Estaba mal cargado', $3, $4
           from movements where id = $1 returning id`,
        [originalId, change.at ?? null, users.chiefA.id, change.voided ?? false],
      )
    )[0].id;
  /** Visita que estuvo `minutes` minutos con un tope de `maxStay`. */
  const stay = async (
    fullName: string,
    enteredAt: string,
    minutes: number | null,
    maxStay: number | null,
    extra: Partial<Stored> = {},
  ) => {
    const entry = await stored({ at: enteredAt, fullName, maxStay, ...extra });
    if (minutes !== null) {
      const exitAt = new Date(Date.parse(enteredAt) + minutes * 60_000).toISOString();
      await stored({ at: exitAt, fullName, direction: 'exit', entryOrigin: entry, lot: extra.lot, post: extra.post });
    }
    return entry;
  };
  const consultation = async (c: {
    at: string;
    visitor: string;
    outcome: 'approved' | 'rejected';
    portal?: boolean;
    lot?: string;
  }) => {
    const lot = lots[c.lot ?? '12'];
    let requestId: string | null = null;
    if (c.portal) {
      requestId = (
        await sql(
          barrioA,
          `insert into consultation_requests (community_id, lot_id, visitor_name, category, shift_id, guard_post_id,
                                              guard_user_id, created_at, call_after, expires_at)
           values ($1, $2, $3, 'visit', $4, $5, $6, $7, $7::timestamptz + interval '1 minute', $7::timestamptz + interval '10 minutes')
           returning id`,
          [barrioA, lot, c.visitor, shifts.sur, posts.sur, users.hugo.id, c.at],
        )
      )[0].id;
    }
    await sql(
      barrioA,
      `insert into consultations (community_id, lot_id, visitor_name, visitor_document, channel, outcome, answered_by_person_id,
                                  answered_by_name, shift_id, guard_user_id, created_at, request_id)
       values ($1, $2, $3, '30111222', $4, $5, $6, 'Olga Propietaria', $7, $8, $9, $10)`,
      [
        barrioA,
        lot,
        c.visitor,
        c.portal ? 'portal' : 'phone',
        c.outcome,
        owner12,
        c.portal ? shifts.sur : shifts.norte,
        c.portal ? users.hugo.id : users.gabi.id,
        c.at,
        requestId,
      ],
    );
  };
  const blockHit = async (at: string, detail: Record<string, unknown>, actor: string | null = 'gabi') =>
    sql(
      barrioA,
      `insert into audit_log (at, actor_user_id, community_id, action, entity, entity_id, detail)
       values ($1, $2, $3, 'block.hit', 'block', $4, $5) returning id::text`,
      [at, actor ? users[actor].id : null, barrioA, block, { blockId: block, ...detail }],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Totales' });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      gabi: await createUser(db, { role: 'guard', communityId: barrioA }),
      hugo: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    await db.query('update users set full_name = $2 where id = $1', [users.gabi.id, 'Gabi Guardia']);
    await db.query('update users set full_name = $2 where id = $1', [users.hugo.id, 'Hugo Guardia']);
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);

    const gate = await createGate(db, barrioA, 'Acceso principal');
    for (const [key, name] of [
      ['norte', 'Puesto Norte'],
      ['sur', 'Puesto Sur'],
    ]) {
      posts[key] = (
        await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
          barrioA,
          gate,
          name,
        ])
      )[0].id;
    }
    for (const code of ['12', '15']) {
      lots[code] = (
        await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, code])
      )[0].id;
    }
    owner12 = (
      await sql(barrioA, `insert into persons (community_id, full_name) values ($1, 'Olga Propietaria') returning id`, [
        barrioA,
      ])
    )[0].id;
    shifts.norte = (
      await sql(
        barrioA,
        `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
         values ($1, $2, $3, '2021-04-01T03:00:00Z', '2021-05-01T03:00:00Z') returning id`,
        [barrioA, posts.norte, users.gabi.id],
      )
    )[0].id;
    shifts.sur = (
      await sql(
        barrioA,
        `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
         values ($1, $2, $3, '2021-04-01T03:00:00Z', '2021-05-01T03:00:00Z') returning id`,
        [barrioA, posts.sur, users.hugo.id],
      )
    )[0].id;
    block = (
      await sql(
        barrioA,
        `insert into block_list_entries (community_id, full_name, document_number, plate, reason, created_by, created_by_name)
         values ($1, 'Bruno Bloqueado', '20999888', 'AA111BB', 'Robo en la UF 15', $2, 'Admin') returning id`,
        [barrioA, users.adminA.id],
      )
    )[0].id;

    // Horas en UTC: Argentina está tres horas atrás.
    await consultation({ at: '2021-04-05T14:00:00Z', visitor: 'Ramiro Rechazado', outcome: 'rejected' });
    await consultation({
      at: '2021-04-06T15:00:00Z',
      visitor: 'Paula Portal',
      outcome: 'rejected',
      portal: true,
      lot: '15',
    });
    await consultation({ at: '2021-04-06T16:00:00Z', visitor: 'Andrea Aprobada', outcome: 'approved' });
    await blockHit('2021-04-07T13:00:00Z', { lotId: lots['15'], fullName: 'Bruno B.', documentNumber: '20999888' });
    await blockHit('2021-04-07T18:00:00Z', { deviceId: 'cam-1', value: 'AA111BB', lotId: null }, null);

    // Tope de 120 minutos: una se pasó 30, otra salió a tiempo, otra sin tope, un residente.
    await stay('Elena Excedida', '2021-04-05T13:00:00Z', 150, 120);
    await stay('Tomás A Tiempo', '2021-04-05T13:30:00Z', 90, 120, { post: 'sur' });
    await stay('Sergio Sin Tope', '2021-04-06T13:00:00Z', 600, null);
    await stay('Rita Residente', '2021-04-06T13:00:00Z', null, 120, { category: 'resident' });
    // Sigue adentro desde abril de 2021: pasó el tope hace mucho.
    await stay('Quique Quedado', '2021-04-08T12:00:00Z', null, 60, { lot: '15' });
    // Ingreso anulado, sin salida: no cuenta aunque haya pasado el tope.
    const voided = await stay('Ana Anulada', '2021-04-08T13:00:00Z', null, 60);
    await corrected(voided, { voided: true });
    // Salió tarde según la carga, pero la corrección dice que salió a tiempo.
    const fixedEntry = await stored({ at: '2021-04-09T13:00:00Z', fullName: 'Carla Corregida', maxStay: 60 });
    const lateExit = await stored({
      at: '2021-04-09T16:00:00Z',
      fullName: 'Carla Corregida',
      direction: 'exit',
      entryOrigin: fixedEntry,
    });
    await corrected(lateExit, { at: '2021-04-09T13:45:00Z' });
    // 02:30 UTC del 10 de abril son las 23:30 del 9 en Argentina.
    await stored({ at: '2021-04-10T02:30:00Z', fullName: 'Nico Nocturno', post: 'sur', category: 'delivery' });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('rechazos', () => {
    type Rejection = {
      kind: string;
      fullName: string;
      lotCode: string | null;
      detail: string;
      guardName: string | null;
    };
    const rows = (res: { body: { rejections: Rejection[] } }) => res.body.rejections;

    test('trae las consultas rechazadas y los frenados por la lista de bloqueo, lo más nuevo primero', async () => {
      const res = await get('rejections', 'adminA', APRIL);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(4);
      expect(rows(res).map((r) => r.fullName)).toEqual([
        'Bruno Bloqueado',
        'Bruno B.',
        'Paula Portal',
        'Ramiro Rechazado',
      ]);
    });

    test('una consulta rechazada dice quién la rechazó y por dónde, con el puesto', async () => {
      const [portal, phone] = rows(await get('rejections', 'adminA', APRIL)).slice(2);
      expect(portal).toMatchObject({
        kind: 'consultation',
        lotCode: '15',
        documentNumber: '30111222',
        detail: 'Rechazó Olga Propietaria desde el portal',
        guardName: 'Hugo Guardia',
        guardPostName: 'Puesto Sur',
      });
      expect(phone).toMatchObject({ detail: 'Rechazó Olga Propietaria por teléfono', guardPostName: 'Puesto Norte' });
    });

    test('un frenado por la lista de bloqueo dice el motivo, y si lo leyó un equipo', async () => {
      const [device, guard] = rows(await get('rejections', 'adminA', APRIL));
      expect(guard).toMatchObject({
        kind: 'block',
        fullName: 'Bruno B.',
        documentNumber: '20999888',
        lotCode: '15',
        detail: 'Robo en la UF 15',
        guardName: 'Gabi Guardia',
        guardPostName: 'Puesto Norte',
      });
      expect(device).toMatchObject({
        kind: 'block',
        fullName: 'Bruno Bloqueado',
        lotCode: null,
        guardName: null,
        detail: 'Leído por un equipo del acceso: Robo en la UF 15',
      });
    });

    test('filtra por UF', async () => {
      const res = await get('rejections', 'adminA', { ...APRIL, lot: '15' });
      expect(rows(res).map((r) => r.fullName)).toEqual(['Bruno B.', 'Paula Portal']);
    });

    test('las consultas aprobadas no son rechazos', async () => {
      const res = await get('rejections', 'adminA', { from: '2021-04-06', to: '2021-04-06' });
      expect(rows(res).map((r) => r.fullName)).toEqual(['Paula Portal']);
    });

    test('la planilla trae una línea por rechazo y la descarga queda en la auditoría', async () => {
      const res = await exported('rejections', 'chiefA', APRIL);
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe('attachment; filename="rechazos_2021-04-01_a_2021-04-30.csv"');
      const lines = linesOf(res);
      expect(lines[0]).toBe('Fecha;Hora;Motivo;Nombre;Documento;UF;Detalle;Guardia;Puesto');
      expect(lines).toHaveLength(5);
      expect(lines[4]).toBe(
        '05/04/2021;11:00;Rechazó la UF;Ramiro Rechazado;30111222;12;Rechazó Olga Propietaria por teléfono;Gabi Guardia;Puesto Norte',
      );
      const audit = await sql<{ detail: Record<string, unknown> }>(
        barrioA,
        `select detail from audit_log where action = 'report.export' and detail->>'report' = 'rejections'`,
      );
      expect(audit).toEqual([
        { detail: { report: 'rejections', from: '2021-04-01', to: '2021-04-30', filters: {}, rows: 4 } },
      ]);
    });
  });

  describe('permanencias excedidas', () => {
    type Overstay = { fullName: string; exitedAt: string | null; minutesOver: number; maxStayMinutes: number };
    const rows = (res: { body: { overstays: Overstay[] } }) => res.body.overstays;

    test('trae a quien salió después del tope y a quien sigue adentro pasado el tope', async () => {
      const res = await get('overstays', 'adminA', APRIL);
      expect(res.status).toBe(200);
      expect(rows(res).map((r) => r.fullName)).toEqual(['Quique Quedado', 'Elena Excedida']);
      expect(res.body.total).toBe(2);
    });

    test('dice cuándo entró, cuándo salió, el tope y por cuántos minutos se pasó', async () => {
      const [, elena] = rows(await get('overstays', 'adminA', APRIL));
      expect(elena).toMatchObject({
        documentNumber: null,
        category: 'visit',
        lotCode: '12',
        enteredAt: '2021-04-05T13:00:00.000Z',
        exitedAt: '2021-04-05T15:30:00.000Z',
        maxStayMinutes: 120,
        minutesOver: 30,
        guardPostName: 'Puesto Norte',
      });
    });

    test('quien sigue adentro figura sin salida y cuenta los minutos hasta ahora', async () => {
      const [quique] = rows(await get('overstays', 'adminA', APRIL));
      expect(quique.exitedAt).toBeNull();
      expect(quique.minutesOver).toBeGreaterThan(60 * 24 * 365);
    });

    test('no trae ingresos anulados ni salidas que una corrección dejó a tiempo', async () => {
      const names = rows(await get('overstays', 'adminA', APRIL)).map((r) => r.fullName);
      expect(names).not.toContain('Ana Anulada');
      expect(names).not.toContain('Carla Corregida');
    });

    test('filtra por UF', async () => {
      const res = await get('overstays', 'adminA', { ...APRIL, lot: '12' });
      expect(rows(res).map((r) => r.fullName)).toEqual(['Elena Excedida']);
    });

    test('la planilla trae una línea por permanencia excedida y queda en la auditoría', async () => {
      const res = await exported('overstays', 'adminA', { ...APRIL, lot: '12' });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="permanencias_2021-04-01_a_2021-04-30.csv"',
      );
      const lines = linesOf(res);
      expect(lines[0]).toBe(
        'Ingreso;Hora;Salida;Hora de salida;Tipo;Nombre;Documento;UF;Tope (minutos);Minutos de más;Puesto',
      );
      expect(lines.slice(1)).toEqual([
        '05/04/2021;10:00;05/04/2021;12:30;Visita;Elena Excedida;;12;120;30;Puesto Norte',
      ]);
      const audit = await sql<{ detail: Record<string, unknown> }>(
        barrioA,
        `select detail from audit_log where action = 'report.export' and detail->>'report' = 'overstays'`,
      );
      expect(audit).toEqual([
        { detail: { report: 'overstays', from: '2021-04-01', to: '2021-04-30', filters: { lot: '12' }, rows: 1 } },
      ]);
    });
  });

  describe('totales', () => {
    type Day = { day: string; entries: number; exits: number; rejections: number; blocked: number; overstays: number; curfew: number };

    test('cuenta por día en hora de Argentina, con todos los días del período', async () => {
      const res = await get('totals', 'adminA', { from: '2021-04-04', to: '2021-04-10' });
      expect(res.status).toBe(200);
      const days = res.body.days as Day[];
      expect(days.map((d) => d.day)).toEqual([
        '2021-04-04',
        '2021-04-05',
        '2021-04-06',
        '2021-04-07',
        '2021-04-08',
        '2021-04-09',
        '2021-04-10',
      ]);
      expect(days[0]).toEqual({ day: '2021-04-04', entries: 0, exits: 0, rejections: 0, blocked: 0, overstays: 0, curfew: 0 });
      expect(days[1]).toEqual({ day: '2021-04-05', entries: 2, exits: 2, rejections: 1, blocked: 0, overstays: 1, curfew: 0 });
      expect(days[2]).toEqual({ day: '2021-04-06', entries: 2, exits: 1, rejections: 1, blocked: 0, overstays: 0, curfew: 0 });
      expect(days[3]).toEqual({ day: '2021-04-07', entries: 0, exits: 0, rejections: 0, blocked: 2, overstays: 0, curfew: 0 });
      // El delivery de las 23:30 cuenta el 9 y no el 10; los anulados no cuentan; la corrección, una vez.
      expect(days[4]).toEqual({ day: '2021-04-08', entries: 1, exits: 0, rejections: 0, blocked: 0, overstays: 1, curfew: 0 });
      expect(days[5]).toEqual({ day: '2021-04-09', entries: 2, exits: 1, rejections: 0, blocked: 0, overstays: 0, curfew: 0 });
      expect(days[6].entries).toBe(0);
    });

    test('suma el período y separa por puesto y por tipo', async () => {
      const res = await get('totals', 'adminA', APRIL);
      expect(res.body.total).toEqual({ entries: 7, exits: 4, rejections: 2, blocked: 2, overstays: 2, curfew: 0 });
      expect(res.body.posts).toEqual([
        { id: posts.norte, name: 'Puesto Norte', entries: 5, exits: 3 },
        { id: posts.sur, name: 'Puesto Sur', entries: 2, exits: 1 },
      ]);
      expect(res.body.categories).toEqual([
        { category: 'visit', entries: 5 },
        { category: 'delivery', entries: 1 },
        { category: 'resident', entries: 1 },
      ]);
    });

    test('la planilla trae un día por línea y la fila del total, y queda en la auditoría', async () => {
      const res = await exported('totals', 'staffA', { from: '2021-04-05', to: '2021-04-06' });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe('attachment; filename="totales_2021-04-05_a_2021-04-06.csv"');
      expect(linesOf(res)).toEqual([
        'Día;Ingresos;Egresos;Rechazos;Frenados por bloqueo;Permanencias excedidas;Pasaron el toque de queda',
        '05/04/2021;2;2;1;0;1;0',
        '06/04/2021;2;1;1;0;0;0',
        'Total;4;3;2;0;1;0',
      ]);
      const audit = await sql<{ detail: Record<string, unknown> }>(
        barrioA,
        `select detail from audit_log where action = 'report.export' and detail->>'report' = 'totals'`,
      );
      expect(audit).toEqual([
        { detail: { report: 'totals', from: '2021-04-05', to: '2021-04-06', filters: {}, rows: 2 } },
      ]);
    });
  });

  describe('período y filtros', () => {
    test.each(['rejections', 'overstays', 'totals'])('%s sin fechas trae los últimos 7 días', async (report) => {
      const res = await get(report, 'adminA');
      expect(res.status).toBe(200);
    });

    test.each(['rejections', 'overstays', 'totals'])('%s rechaza un período al revés', async (report) => {
      const res = await get(report, 'adminA', { from: '2021-04-10', to: '2021-04-01' });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field: 'to', message: 'El período está al revés' }]);
    });

    test('los totales no aceptan filtro por UF', async () => {
      expect((await get('totals', 'adminA', { ...APRIL, lot: '12' })).status).toBe(400);
    });
  });

  describe('quién los ve', () => {
    const reports = ['rejections', 'overstays', 'totals'];

    test.each(['adminA', 'staffA', 'chiefA'])('%s, que ve todo el barrio, saca los tres reportes', async (who) => {
      for (const report of reports) {
        expect((await get(report, who, APRIL)).status).toBe(200);
        expect((await exported(report, who, APRIL)).status).toBe(200);
      }
    });

    test.each(['gabi', 'supervisorA', 'ownerA', 'adminB'])('%s no los saca', async (who) => {
      for (const report of reports) {
        expect((await get(report, who, APRIL)).status).toBe(403);
        expect((await exported(report, who, APRIL)).status).toBe(403);
      }
    });

    test('sin sesión no hay reportes', async () => {
      for (const report of reports) expect((await api().get(path(report)).query(APRIL)).status).toBe(401);
    });

    test('otro barrio no ve nada de este', async () => {
      expect((await get('rejections', 'adminB', APRIL, barrioB)).body).toEqual({ rejections: [], total: 0 });
      expect((await get('overstays', 'adminB', APRIL, barrioB)).body).toEqual({ overstays: [], total: 0 });
      expect((await get('totals', 'adminB', APRIL, barrioB)).body.total).toEqual({
        entries: 0,
        exits: 0,
        rejections: 0,
        blocked: 0,
        overstays: 0,
        curfew: 0,
      });
    });
  });
});
