import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

describe('reporte de movimientos', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const lots: Record<string, string> = {};
  let post1: string;
  const shifts: Record<string, string> = {};

  type Row = { id: string; fullName: string; lotCode: string; voided: boolean; guardName: string; direction: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}/reports/movements`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  const report = (who: string, query: Record<string, string> = {}, barrio = barrioA) => api().get(base(barrio)).query(query).set(as(who));
  const exported = (who: string, query: Record<string, string> = {}, barrio = barrioA) =>
    api().get(`${base(barrio)}/export`).query(query).set(as(who)).buffer(true);
  /** Marzo de 2021: un período viejo, para que nada de lo que cargan otras pruebas se mezcle. */
  const MARCH = { from: '2021-03-01', to: '2021-03-31' };
  const names = (res: { body: { movements: Row[] } }) => res.body.movements.map((m) => m.fullName);

  interface Stored {
    at: string;
    fullName: string;
    lot?: string;
    guard?: string;
    direction?: 'entry' | 'exit';
    category?: string;
    document?: string | null;
    plate?: string | null;
    notes?: string | null;
  }
  /** Movimiento cargado directo en la base, para ponerle la fecha y los datos que hagan falta. */
  const stored = async (m: Stored, barrio = barrioA) => {
    const guard = m.guard ?? 'gabi';
    const direction = m.direction ?? 'entry';
    return (
      await sql(
        barrio,
        `with nuevo as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, document_number, lot_id, plate, notes, basis)
         select id, id, $1, $2, $3::timestamptz, $4, $5, $6, 'manual', $7, $8, $9, $10, $11, $12, $13 from nuevo returning id`,
        [
          barrio,
          direction,
          m.at,
          shifts[guard],
          post1,
          users[guard].id,
          m.category ?? 'visit',
          m.fullName,
          m.document ?? null,
          lots[m.lot ?? '12'],
          m.plate ?? null,
          m.notes ?? null,
          direction === 'entry' ? 'registry' : null,
        ],
      )
    )[0].id;
  };
  /** Corrección de un movimiento: un registro nuevo que apunta al original. */
  const corrected = async (originalId: string, change: { fullName?: string; voided?: boolean }) =>
    (
      await sql(
        barrioA,
        `insert into movements (origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id, method,
                                category, full_name, document_number, lot_id, plate, basis, corrects_movement_id,
                                correction_reason, corrected_by_user_id, voided)
         select origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id, method, category,
                coalesce($2, full_name), document_number, lot_id, plate, basis, id, 'Estaba mal cargado', $3, $4
           from movements where id = $1 returning id`,
        [originalId, change.fullName ?? null, users.chiefA.id, change.voided ?? false],
      )
    )[0].id;

  const auditOf = async (action: string) =>
    sql<{ actor_user_id: string | null; detail: Record<string, unknown> }>(
      barrioA,
      'select actor_user_id, detail from audit_log where action = $1 order by id',
      [action],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Reportes' });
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
    post1 = (await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [barrioA, gate, 'Puesto 1']))[0].id;
    for (const code of ['12', '15', '7B']) {
      lots[code] = (await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, code]))[0].id;
    }
    for (const guard of ['gabi', 'hugo']) {
      shifts[guard] = (
        await sql(
          barrioA,
          `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
           values ($1, $2, $3, '2021-03-01T03:00:00Z', '2021-04-01T03:00:00Z') returning id`,
          [barrioA, post1, users[guard].id],
        )
      )[0].id;
    }

    // Horas en UTC: Argentina está tres horas atrás.
    await stored({ at: '2021-03-02T13:00:00Z', fullName: 'Valentín Visita', document: '25111222', plate: 'AB123CD' });
    await stored({ at: '2021-03-02T15:00:00Z', fullName: 'Valentín Visita', document: '25111222', plate: 'AB123CD', direction: 'exit' });
    await stored({ at: '2021-03-03T12:00:00Z', fullName: 'Darío Delivery', lot: '15', guard: 'hugo', category: 'delivery' });
    await stored({ at: '2021-03-04T12:00:00Z', fullName: 'Ana Gómez', lot: '7B', category: 'resident', plate: 'AC456DE', guard: 'hugo' });
    // 02:30 UTC del 6 de marzo son las 23:30 del 5 en Argentina.
    await stored({ at: '2021-03-06T02:30:00Z', fullName: 'Nico Nocturno', lot: '15' });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('período', () => {
    test('trae los movimientos del período, lo más nuevo primero, con el total', async () => {
      const res = await report('adminA', MARCH);
      expect(res.status).toBe(200);
      expect(names(res)).toEqual(['Nico Nocturno', 'Ana Gómez', 'Darío Delivery', 'Valentín Visita', 'Valentín Visita']);
      expect(res.body.total).toBe(5);
      expect(res.body.movements[0]).toMatchObject({ lotCode: '15', guardName: 'Gabi Guardia', guardPostName: 'Puesto 1', direction: 'entry' });
    });

    test('el desde y el hasta se cuentan enteros, con la hora de Argentina', async () => {
      expect(names(await report('adminA', { from: '2021-03-05', to: '2021-03-05' }))).toEqual(['Nico Nocturno']);
      expect(names(await report('adminA', { from: '2021-03-06', to: '2021-03-06' }))).toEqual([]);
      expect(names(await report('adminA', { from: '2021-03-02', to: '2021-03-03' }))).toEqual(['Darío Delivery', 'Valentín Visita', 'Valentín Visita']);
    });

    test('sin fechas trae los últimos 7 días', async () => {
      const recent = await stored({ at: new Date(Date.now() - 6 * 86_400_000).toISOString(), fullName: 'Reciente de la Semana' });
      const old = await stored({ at: new Date(Date.now() - 8 * 86_400_000).toISOString(), fullName: 'Viejo de Hace Ocho' });
      const ids = (await report('adminA')).body.movements.map((m: Row) => m.id);
      expect(ids).toContain(recent);
      expect(ids).not.toContain(old);
    });

    test.each([
      ['solo el desde', { from: '2021-03-01' }],
      ['solo el hasta', { to: '2021-03-01' }],
      ['el período al revés', { from: '2021-03-10', to: '2021-03-01' }],
      ['una fecha mal escrita', { from: 'ayer', to: 'hoy' }],
      ['un período de más de un año', { from: '2020-01-01', to: '2021-03-01' }],
    ])('con %s responde 400', async (_caso, query) => {
      expect((await report('adminA', query)).status).toBe(400);
      expect((await exported('adminA', query)).status).toBe(400);
    });

    test('un período puede abarcar hasta un año entero', async () => {
      expect((await report('adminA', { from: '2020-03-31', to: '2021-03-31' })).status).toBe(200);
    });
  });

  describe('filtros', () => {
    test('por lote, sin importar mayúsculas', async () => {
      expect(names(await report('adminA', { ...MARCH, lot: '7b' }))).toEqual(['Ana Gómez']);
      expect(names(await report('adminA', { ...MARCH, lot: '15' }))).toEqual(['Nico Nocturno', 'Darío Delivery']);
      // El lote 1 no existe: no trae los del 12 ni los del 15.
      expect(names(await report('adminA', { ...MARCH, lot: '1' }))).toEqual([]);
    });

    test('por persona, con parte del nombre y sin acentos', async () => {
      expect(names(await report('adminA', { ...MARCH, person: 'dario' }))).toEqual(['Darío Delivery']);
      expect(names(await report('adminA', { ...MARCH, person: 'GOMEZ' }))).toEqual(['Ana Gómez']);
    });

    test('por persona, con el documento escrito con puntos', async () => {
      expect(names(await report('adminA', { ...MARCH, person: '25.111.222' }))).toEqual(['Valentín Visita', 'Valentín Visita']);
    });

    test('por patente, entera o una parte, con o sin espacios', async () => {
      expect(names(await report('adminA', { ...MARCH, plate: 'ab 123 cd' }))).toEqual(['Valentín Visita', 'Valentín Visita']);
      expect(names(await report('adminA', { ...MARCH, plate: '456' }))).toEqual(['Ana Gómez']);
    });

    test('por guardia', async () => {
      expect(names(await report('adminA', { ...MARCH, guardId: users.hugo.id }))).toEqual(['Ana Gómez', 'Darío Delivery']);
    });

    test('por sentido y por tipo', async () => {
      expect(names(await report('adminA', { ...MARCH, direction: 'exit' }))).toEqual(['Valentín Visita']);
      expect(names(await report('adminA', { ...MARCH, category: 'delivery' }))).toEqual(['Darío Delivery']);
    });

    test('los filtros se suman', async () => {
      expect(names(await report('adminA', { ...MARCH, lot: '15', guardId: users.hugo.id }))).toEqual(['Darío Delivery']);
      expect(names(await report('adminA', { ...MARCH, lot: '15', person: 'valentin' }))).toEqual([]);
    });

    test('un filtro vacío no filtra', async () => {
      expect((await report('adminA', { ...MARCH, lot: '', person: ' ', plate: '', guardId: '', direction: '', category: '' })).body.total).toBe(5);
    });

    test.each([
      ['un guardia que no es un id', { guardId: 'hugo' }],
      ['un sentido que no existe', { direction: 'adentro' }],
      ['un tipo que no existe', { category: 'colado' }],
      ['una persona de una sola letra', { person: 'a' }],
      ['una patente de dos caracteres', { plate: 'ab' }],
      ['un filtro que no existe', { color: 'rojo' }],
    ])('con %s responde 400', async (_caso, query) => {
      expect((await report('adminA', { ...MARCH, ...query })).status).toBe(400);
    });

    test('trae a los guardias que registraron movimientos en el barrio, para elegir', async () => {
      const res = await report('adminA', MARCH);
      expect(res.body.guards).toEqual([
        { id: users.gabi.id, name: 'Gabi Guardia' },
        { id: users.hugo.id, name: 'Hugo Guardia' },
      ]);
    });
  });

  describe('correcciones', () => {
    test('de un movimiento corregido se ve la última versión, una sola vez', async () => {
      const original = await stored({ at: '2021-02-10T12:00:00Z', fullName: 'Jose Peres' });
      const fixed = await corrected(original, { fullName: 'José Pérez' });
      const res = await report('adminA', { from: '2021-02-10', to: '2021-02-10' });
      expect(res.body.movements.map((m: Row) => m.id)).toEqual([fixed]);
      expect(res.body.total).toBe(1);
      expect(names(await report('adminA', { from: '2021-02-10', to: '2021-02-10', person: 'peres' }))).toEqual([]);
    });

    test('un movimiento anulado figura, marcado como anulado', async () => {
      const original = await stored({ at: '2021-02-11T12:00:00Z', fullName: 'Cargado por Error' });
      await corrected(original, { voided: true });
      const res = await report('adminA', { from: '2021-02-11', to: '2021-02-11' });
      expect(res.body.movements).toHaveLength(1);
      expect(res.body.movements[0]).toMatchObject({ fullName: 'Cargado por Error', voided: true });
    });
  });

  describe('quién lo ve', () => {
    test.each(['adminA', 'staffA', 'chiefA'])('%s, que ve todo el barrio, saca el reporte', async (who) => {
      expect((await report(who, MARCH)).status).toBe(200);
      expect((await exported(who, MARCH)).status).toBe(200);
    });

    test.each(['gabi', 'supervisorA', 'ownerA', 'adminB'])('%s no saca el reporte del barrio', async (who) => {
      expect((await report(who, MARCH)).status).toBe(403);
      expect((await exported(who, MARCH)).status).toBe(403);
    });

    test('sin sesión no hay reporte', async () => {
      expect((await api().get(base()).query(MARCH)).status).toBe(401);
      expect((await api().get(`${base()}/export`).query(MARCH)).status).toBe(401);
    });

    test('el reporte de un barrio no trae movimientos de otro', async () => {
      const res = await report('adminB', MARCH, barrioB);
      expect(res.body).toEqual({ movements: [], total: 0, guards: [] });
    });
  });

  describe('tope de la lista', () => {
    test('la pantalla trae los 500 más nuevos y el total dice cuántos hay', async () => {
      await sql(
        barrioA,
        `with nuevos as (select gen_random_uuid() as id, n from generate_series(1, 503) n)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, lot_id, basis)
         select id, id, $1, 'entry', '2021-01-10T12:00:00Z'::timestamptz + make_interval(mins => n), $2, $3, $4, 'manual',
                'visit', 'Visita ' || n, $5, 'registry' from nuevos`,
        [barrioA, shifts.gabi, post1, users.gabi.id, lots['12']],
      );
      const res = await report('adminA', { from: '2021-01-10', to: '2021-01-10' });
      expect(res.body.total).toBe(503);
      expect(res.body.movements).toHaveLength(500);
      expect(res.body.movements[0].fullName).toBe('Visita 503');
    });
  });

  describe('planilla', () => {
    const linesOf = (res: { text: string }) => res.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');

    test('se descarga como planilla con nombre de archivo según el período, y no se guarda en caché', async () => {
      const res = await exported('adminA', MARCH);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toBe('attachment; filename="movimientos_2021-03-01_a_2021-03-31.csv"');
      expect(res.headers['cache-control']).toBe('private, no-store');
      // Con la marca de UTF-8 al principio, Excel muestra bien los acentos.
      expect(res.text.charCodeAt(0)).toBe(0xfeff);
    });

    test('trae una fila por movimiento con los mismos filtros que la pantalla, en hora de Argentina', async () => {
      const lines = linesOf(await exported('adminA', { ...MARCH, lot: '15' }));
      expect(lines).toEqual([
        'Fecha;Hora;Sentido;Tipo;Nombre;Documento;Lote;Patente;Acompañantes;Motivo del ingreso;Guardia;Puesto;Acceso;Estado;Observaciones',
        '05/03/2021;23:30;Ingreso;Visita;Nico Nocturno;;15;;0;Figura en el padrón;Gabi Guardia;Puesto 1;Acceso principal;Vigente;',
        '03/03/2021;09:00;Ingreso;Delivery;Darío Delivery;;15;;0;Figura en el padrón;Hugo Guardia;Puesto 1;Acceso principal;Vigente;',
      ]);
    });

    test('un egreso no lleva motivo y un movimiento anulado lo dice', async () => {
      const exit = linesOf(await exported('adminA', { ...MARCH, direction: 'exit' }))[1];
      expect(exit).toBe('02/03/2021;12:00;Egreso;Visita;Valentín Visita;25111222;12;AB123CD;0;;Gabi Guardia;Puesto 1;Acceso principal;Vigente;');
      const voided = linesOf(await exported('adminA', { from: '2021-02-11', to: '2021-02-11' }))[1];
      expect(voided.split(';')[13]).toBe('Anulado');
      const fixed = linesOf(await exported('adminA', { from: '2021-02-10', to: '2021-02-10' }))[1];
      expect(fixed.split(';')[13]).toBe('Corregido');
    });

    test('un texto con punto y coma, comillas o salto de línea va entre comillas', async () => {
      await stored({ at: '2021-02-12T12:00:00Z', fullName: 'Fletes "El Rápido"; S.A.', notes: 'Dejó dos bultos\nen la guardia' });
      const res = await exported('adminA', { from: '2021-02-12', to: '2021-02-12' });
      expect(res.text).toContain(';"Fletes ""El Rápido""; S.A.";');
      expect(res.text).toContain(';"Dejó dos bultos\nen la guardia"\r\n');
    });

    test.each(['=HYPERLINK("http://malo")', '+54 11', '-1+1', '@cmd', '\tcon tabulación'])(
      'un texto que empieza como fórmula (%j) se escribe como texto, para que la planilla no lo ejecute',
      async (text) => {
        await stored({ at: '2021-02-13T12:00:00Z', fullName: 'Visita con Nota', notes: text });
        const res = await exported('adminA', { from: '2021-02-13', to: '2021-02-13' });
        const safe = `'${text}`.replace(/"/g, '""').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        expect(res.text).toMatch(new RegExp(`;"?${safe}"?\\r\\n`));
      },
    );

    test('descargar la planilla queda en la auditoría, con los filtros y la cantidad de filas', async () => {
      const before = (await auditOf('report.export')).length;
      await exported('chiefA', { ...MARCH, lot: '15' });
      const entries = await auditOf('report.export');
      expect(entries).toHaveLength(before + 1);
      expect(entries[entries.length - 1]).toEqual({
        actor_user_id: users.chiefA.id,
        detail: { report: 'movements', from: '2021-03-01', to: '2021-03-31', filters: { lot: '15' }, rows: 2 },
      });
    });

    test('mirar el reporte en pantalla no suma entradas de auditoría', async () => {
      const before = (await auditOf('report.export')).length;
      await report('adminA', MARCH);
      expect(await auditOf('report.export')).toHaveLength(before);
    });

    test('la planilla trae todo el período aunque la pantalla muestre 500', async () => {
      const lines = linesOf(await exported('adminA', { from: '2021-01-10', to: '2021-01-10' }));
      expect(lines).toHaveLength(504);
    });

    test('un período con más de 10.000 movimientos no se exporta: pide achicarlo', async () => {
      await sql(
        barrioA,
        `with nuevos as (select gen_random_uuid() as id, n from generate_series(1, 10001) n)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, lot_id, basis)
         select id, id, $1, 'entry', '2020-06-10T12:00:00Z'::timestamptz + make_interval(secs => n), $2, $3, $4, 'manual',
                'visit', 'Visita ' || n, $5, 'registry' from nuevos`,
        [barrioA, shifts.gabi, post1, users.gabi.id, lots['12']],
      );
      const res = await exported('adminA', { from: '2020-06-10', to: '2020-06-10' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('El período tiene más de 10.000 movimientos. Achicalo o sumá filtros para descargarlo.');
    }, 60_000);
  });
});
