import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AUDIT_CATALOG } from '../src/audit/audit-catalog';
import { DETAIL_KEYS } from '../src/audit/audit-detail';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

describe('registro de auditoría', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Entry = { id: string; at: string; action: string; label: string; area: string; actorName: string | null; detail: Record<string, unknown>; facts: { label: string; value: string }[] };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}/audit`;
  const audit = (who: string, query: Record<string, string> = {}, barrio = barrioA) => api().get(base(barrio)).query(query).set(as(who));
  const actions = (res: { body: { entries: Entry[] } }) => res.body.entries.map((e) => e.action);
  /** Marzo de 2021: un período viejo, para que nada de lo que cargan otras pruebas se mezcle. */
  const MARCH = { from: '2021-03-01', to: '2021-03-31' };

  /** Entrada cargada directo en la base, para ponerle fecha. `barrio` nulo es una acción de plataforma. */
  const stored = async (action: string, at: string, actor: string | null = 'adminA', detail: Record<string, unknown> = {}, barrio: string | null = barrioA) => {
    const insert = (tx: { query: (text: string, params: unknown[]) => Promise<{ rows: { id: string }[] }> }) =>
      tx.query(
        `insert into audit_log (at, actor_user_id, community_id, action, entity, entity_id, detail)
         values ($1, $2, $3, $4, 'prueba', 'abc', $5) returning id::text`,
        [at, actor === null ? null : users[actor].id, barrio, action, detail],
      );
    const { rows } = barrio === null ? await insert(db) : await db.withCommunity(barrio, insert);
    return rows[0].id;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio Auditado' });
    barrioB = await createCommunity(db);

    Object.assign(users, {
      superAdmin: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    await db.query('update users set full_name = $2 where id = $1', [users.adminA.id, 'Alma Administradora']);
    await db.query('update users set full_name = $2 where id = $1', [users.guardA.id, 'Gabi Guardia']);
    await db.query('update users set full_name = $2 where id = $1', [users.ownerA.id, 'Ana Gómez']);
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);

    // Horas en UTC: Argentina está tres horas atrás.
    await stored('registry.import', '2021-03-02T13:00:00Z', 'adminA', { created: 120 });
    await stored('shift.open', '2021-03-03T09:00:00Z', 'guardA');
    await stored('movement.entry', '2021-03-03T12:00:00Z', 'guardA', { category: 'visit' });
    await stored('authorization.create', '2021-03-04T12:00:00Z', 'ownerA');
    await stored('authorization.guest_update', '2021-03-04T15:00:00Z', null);
    await stored('announcement.create', '2021-03-05T12:00:00Z', 'adminA', { scheduled: false });
    // 02:30 UTC del 7 de marzo son las 23:30 del 6 en Argentina.
    await stored('movement.correct', '2021-03-07T02:30:00Z', 'chiefA');
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('lo que ve la administración', () => {
    test('ve todo lo que se hizo en el barrio, lo más nuevo primero, dicho en castellano', async () => {
      const res = await audit('adminA', MARCH);
      expect(res.status).toBe(200);
      expect(actions(res)).toEqual([
        'movement.correct',
        'announcement.create',
        'authorization.guest_update',
        'authorization.create',
        'movement.entry',
        'shift.open',
        'registry.import',
      ]);
      expect(res.body.entries[6]).toEqual({
        id: expect.any(String),
        at: '2021-03-02T13:00:00.000Z',
        action: 'registry.import',
        label: 'Importó el padrón desde una planilla',
        area: 'registry',
        actorName: 'Alma Administradora',
        entity: 'prueba',
        entityId: 'abc',
        detail: { created: 120 },
        facts: [{ label: 'Nuevos', value: '120' }],
      });
      expect(res.body.nextBefore).toBeNull();
    });

    test('lo que hizo alguien sin cuenta, como un invitado con su enlace, figura sin nombre', async () => {
      const res = await audit('adminA', MARCH);
      expect(res.body.entries[2]).toMatchObject({ action: 'authorization.guest_update', actorName: null, area: 'invitations' });
    });

    test('trae las áreas para filtrar', async () => {
      const res = await audit('adminA', MARCH);
      expect(res.body.areas.map((a: { id: string }) => a.id)).toEqual([
        'security',
        'registry',
        'users',
        'invitations',
        'announcements',
        'amenities',
        'requests',
        'infractions',
        'polls',
        'fees',
        'settings',
        'reports',
      ]);
      expect(res.body.areas[0]).toEqual({ id: 'security', label: 'Guardia' });
    });

    test('una acción que el catálogo no conoce figura igual, con su código', async () => {
      await stored('algo.nuevo', '2021-01-05T12:00:00Z');
      const res = await audit('adminA', { from: '2021-01-05', to: '2021-01-05' });
      expect(res.body.entries[0]).toMatchObject({ action: 'algo.nuevo', label: 'algo.nuevo', area: 'other' });
    });

    test.each(['adminA', 'superAdmin'])('%s ve la auditoría completa del barrio', async (who) => {
      expect((await audit(who, MARCH)).body.entries).toHaveLength(7);
    });
  });

  describe('filtros', () => {
    test('el período se cuenta en días enteros con la hora de Argentina', async () => {
      expect(actions(await audit('adminA', { from: '2021-03-06', to: '2021-03-06' }))).toEqual(['movement.correct']);
      expect(actions(await audit('adminA', { from: '2021-03-07', to: '2021-03-07' }))).toEqual([]);
      expect(actions(await audit('adminA', { from: '2021-03-03', to: '2021-03-04' }))).toEqual([
        'authorization.guest_update',
        'authorization.create',
        'movement.entry',
        'shift.open',
      ]);
    });

    test('sin fechas trae los últimos 7 días', async () => {
      const recent = await stored('lot.create', new Date(Date.now() - 6 * 86_400_000).toISOString());
      const old = await stored('lot.create', new Date(Date.now() - 8 * 86_400_000).toISOString());
      const ids = (await audit('adminA')).body.entries.map((e: Entry) => e.id);
      expect(ids).toContain(recent);
      expect(ids).not.toContain(old);
    });

    test('por área', async () => {
      expect(actions(await audit('adminA', { ...MARCH, area: 'security' }))).toEqual(['movement.correct', 'movement.entry', 'shift.open']);
      expect(actions(await audit('adminA', { ...MARCH, area: 'invitations' }))).toEqual(['authorization.guest_update', 'authorization.create']);
      expect(actions(await audit('adminA', { ...MARCH, area: 'reports' }))).toEqual([]);
    });

    test('por quién lo hizo, con parte del nombre y sin acentos', async () => {
      expect(actions(await audit('adminA', { ...MARCH, actor: 'gomez' }))).toEqual(['authorization.create']);
      expect(actions(await audit('adminA', { ...MARCH, actor: 'GABI' }))).toEqual(['movement.entry', 'shift.open']);
    });

    test('los filtros se suman', async () => {
      expect(actions(await audit('adminA', { ...MARCH, area: 'security', actor: 'gabi', from: '2021-03-03', to: '2021-03-03' }))).toEqual([
        'movement.entry',
        'shift.open',
      ]);
    });

    test.each([
      ['solo el desde', { from: '2021-03-01' }],
      ['el período al revés', { from: '2021-03-10', to: '2021-03-01' }],
      ['una fecha mal escrita', { from: 'ayer', to: 'hoy' }],
      ['un período de más de un año', { from: '2020-01-01', to: '2021-03-01' }],
      ['un área que no existe', { ...MARCH, area: 'chismes' }],
      ['un filtro que no existe', { ...MARCH, color: 'rojo' }],
      ['un punto de partida que no es un número', { ...MARCH, before: 'ayer' }],
    ])('con %s responde 400', async (_caso, query) => {
      expect((await audit('adminA', query)).status).toBe(400);
    });
  });

  describe('de a 100', () => {
    test('trae 100 entradas y dice desde dónde seguir', async () => {
      await db.withCommunity(barrioA, (tx) =>
        tx.query(
          `insert into audit_log (at, actor_user_id, community_id, action, entity, detail)
           select '2021-02-10T12:00:00Z'::timestamptz + make_interval(mins => n), $2, $1, 'lot.create', 'lot', jsonb_build_object('n', n)
             from generate_series(1, 230) n`,
          [barrioA, users.adminA.id],
        ),
      );
      const day = { from: '2021-02-10', to: '2021-02-10' };
      const first = await audit('adminA', day);
      expect(first.body.entries).toHaveLength(100);
      expect(first.body.entries[0].detail).toEqual({ n: 230 });
      expect(first.body.nextBefore).toBe(first.body.entries[99].id);

      const second = await audit('adminA', { ...day, before: first.body.nextBefore });
      expect(second.body.entries).toHaveLength(100);
      expect(second.body.entries[0].detail).toEqual({ n: 130 });

      const third = await audit('adminA', { ...day, before: second.body.nextBefore });
      expect(third.body.entries).toHaveLength(30);
      expect(third.body.entries[29].detail).toEqual({ n: 1 });
      expect(third.body.nextBefore).toBeNull();
    });
  });

  describe('el jefe de seguridad', () => {
    test('ve solo lo que hace la guardia', async () => {
      const res = await audit('chiefA', MARCH);
      expect(res.status).toBe(200);
      expect(actions(res)).toEqual(['movement.correct', 'movement.entry', 'shift.open']);
      expect(res.body.areas).toEqual([{ id: 'security', label: 'Guardia' }]);
    });

    test('no puede pedir otra área', async () => {
      const res = await audit('chiefA', { ...MARCH, area: 'registry' });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo podés ver la auditoría de la guardia.');
      expect((await audit('chiefA', { ...MARCH, area: 'security' })).status).toBe(200);
    });

    test('no ve una acción que el catálogo no conoce', async () => {
      const res = await audit('chiefA', { from: '2021-01-05', to: '2021-01-05' });
      expect(res.body.entries).toEqual([]);
    });
  });

  describe('quién no la ve', () => {
    test.each(['staffA', 'supervisorA', 'guardA', 'ownerA', 'adminB'])('%s no ve la auditoría del barrio', async (who) => {
      expect((await audit(who, MARCH)).status).toBe(403);
    });

    test('sin sesión no hay auditoría', async () => {
      expect((await api().get(base()).query(MARCH)).status).toBe(401);
    });

    test('la auditoría de un barrio no trae lo de otro ni lo de la plataforma', async () => {
      await stored('lot.create', '2021-03-10T12:00:00Z', 'adminB', {}, barrioB);
      await stored('community.create', '2021-03-11T12:00:00Z', 'superAdmin', {}, null);
      expect((await audit('adminA', MARCH)).body.entries).toHaveLength(7);
      expect(actions(await audit('adminB', MARCH, barrioB))).toEqual(['lot.create']);
    });
  });

  describe('detalle legible', () => {
    let lot: string;
    let person: string;
    let post: string;
    let gate: string;
    let otherPerson: string;
    let day = 0;
    /** Cada caso en un día propio de junio de 2021 (no lo usa otra prueba): la auditoría no se borra. */
    const factsOf = async (detail: Record<string, unknown>, action = 'movement.entry') => {
      const date = `2021-06-${String(++day).padStart(2, '0')}`;
      await stored(action, `${date}T12:00:00Z`, 'adminA', detail);
      const res = await audit('adminA', { from: date, to: date });
      expect(res.body.entries).toHaveLength(1);
      return res.body.entries[0].facts as { label: string; value: string }[];
    };

    beforeAll(async () => {
      const one = async (barrio: string, text: string, params: unknown[]) =>
        db.withCommunity(barrio, async (tx) => (await tx.query<{ id: string }>(text, params)).rows[0].id);
      lot = await one(barrioA, `insert into lots (community_id, code) values ($1, '12') returning id`, [barrioA]);
      person = await one(barrioA, `insert into persons (community_id, full_name) values ($1, 'Ana Gómez') returning id`, [barrioA]);
      gate = await one(barrioA, `insert into gates (community_id, name) values ($1, 'Acceso norte') returning id`, [barrioA]);
      post = await one(barrioA, `insert into guard_posts (community_id, gate_id, name) values ($1, $2, 'Puesto 1') returning id`, [barrioA, gate]);
      otherPerson = await one(barrioB, `insert into persons (community_id, full_name) values ($1, 'Persona de Otro Barrio') returning id`, [barrioB]);
    });

    test('los permisos ajustados se leen con el nombre de cada acción, y lo vacío dice «Nada»', async () => {
      const facts = await factsOf(
        { role: 'guard', granted: ['blocklist.manage'], revoked: [] },
        'community.permissions_update',
      );
      expect(facts).toEqual([
        { label: 'Rol', value: 'Guardia' },
        { label: 'Le da además', value: 'Cargar y levantar bloqueos' },
        { label: 'Le saca', value: 'Nada' },
      ]);
    });

    test('las referencias se leen con el nombre: UF, persona, cuenta, puesto y acceso', async () => {
      const facts = await factsOf({ lotId: lot, personId: person, userId: users.guardA.id, guardPostId: post, gateId: gate });
      expect(facts).toEqual([
        { label: 'UF', value: '12' },
        { label: 'Persona', value: 'Ana Gómez' },
        { label: 'Cuenta', value: 'Gabi Guardia' },
        { label: 'Puesto', value: 'Puesto 1' },
        { label: 'Acceso', value: 'Acceso norte' },
      ]);
    });

    test('las rondas se leen con el nombre del punto y del recorrido, sin números internos', async () => {
      const one = async (text: string, params: unknown[]) =>
        db.withCommunity(barrioA, async (tx) => (await tx.query<{ id: string }>(text, params)).rows[0].id);
      const point = await one(`insert into checkpoints (community_id, name) values ($1, 'Plaza central') returning id`, [
        barrioA,
      ]);
      const route = await one(
        `insert into patrol_routes (community_id, name, max_minutes, checkpoint_ids) values ($1, 'Vuelta perimetral', 30, array[$2::uuid]) returning id`,
        [barrioA, point],
      );
      expect(await factsOf({ checkpointId: point }, 'checkpoint.create')).toEqual([
        { label: 'Punto', value: 'Plaza central' },
      ]);
      expect(await factsOf({ routeId: route }, 'patrol_route.create')).toEqual([
        { label: 'Recorrido', value: 'Vuelta perimetral' },
      ]);
      expect(await factsOf({ patrolId: point, status: 'incomplete', missing: 2 }, 'patrol.end')).toEqual([
        { label: 'Puntos sin marcar', value: '2' },
        { label: 'Estado', value: 'Incompleta' },
      ]);
    });

    test('los números internos no se muestran, ni el nombre de alguien de otro barrio', async () => {
      const facts = await factsOf({ blockId: lot, workId: lot, personId: otherPerson, reason: 'Rompió la barrera' });
      expect(facts).toEqual([{ label: 'Motivo', value: 'Rompió la barrera' }]);
    });

    test('los valores se dicen en castellano: tipos, sí y no, montos y fechas', async () => {
      const facts = await factsOf({
        category: 'visit',
        kind: 'tenant',
        role: 'security_chief',
        voided: true,
        byAdministration: false,
        amount: 1500.5,
        validUntil: '2021-03-10',
        closesAt: '2021-03-10T15:30:00.000Z',
        decision: 'no_shift',
      });
      expect(facts).toEqual([
        { label: 'Tipo', value: 'Visita' },
        { label: 'Tipo', value: 'Inquilino' },
        { label: 'Rol', value: 'Jefe de seguridad' },
        { label: 'Hasta', value: '10/03/2021' },
        { label: 'Monto', value: '$ 1.500,50' },
        { label: 'Lo hizo la administración', value: 'No' },
        { label: 'Cierra', value: '10/03/2021 12:30' },
        { label: 'Qué decidió', value: 'No abrió: no había guardia de turno' },
        { label: 'Anulado', value: 'Sí' },
      ]);
    });

    test('los campos que se cambiaron se nombran en castellano', async () => {
      const facts = await factsOf({ fields: ['fullName', 'documentNumber'], changed: ['validUntil', 'managerPhone'] });
      expect(facts).toEqual([
        { label: 'Qué cambió', value: 'Hasta, Teléfono del responsable' },
        { label: 'Qué cambió', value: 'Nombre, Documento' },
      ]);
    });

    test('un cambio de reglas de acceso dice cada regla, de cuánto a cuánto', async () => {
      const facts = await factsOf(
        { changed: { consultationTimeoutSeconds: { from: 60, to: 90 }, deliveryStayMinutes: { from: 60, to: 30 } } },
        'community.rules_update',
      );
      expect(facts).toEqual([
        {
          label: 'Qué cambió',
          value: 'Espera antes de llamar por teléfono (segundos): de 60 a 90 · Permanencia máxima de un delivery (minutos): de 60 a 30',
        },
      ]);
    });

    test('el resumen de una planilla del padrón dice cuántos eran nuevos', async () => {
      const facts = await factsOf(
        { lots: { created: 2, existing: 1 }, persons: { created: 5, existing: 0 }, links: { created: 5, existing: 0 }, vehicles: { created: 0, existing: 0 } },
        'registry.import',
      );
      expect(facts).toEqual([
        { label: 'UF', value: '2 nuevas, 1 ya estaba' },
        { label: 'Personas', value: '5 nuevas, 0 ya estaban' },
        { label: 'Vínculos', value: '5 nuevos, 0 ya estaban' },
        { label: 'Vehículos', value: '0 nuevos, 0 ya estaban' },
      ]);
    });

    test('la planilla descargada dice qué reporte, el período y los filtros', async () => {
      const facts = await factsOf(
        { report: 'rejections', from: '2021-03-01', to: '2021-03-31', filters: { lot: '12', guardId: users.guardA.id }, rows: 4 },
        'report.export',
      );
      expect(facts).toEqual([
        { label: 'Reporte', value: 'Rechazos' },
        { label: 'Desde', value: '01/03/2021' },
        { label: 'Hasta', value: '31/03/2021' },
        { label: 'Filtros', value: 'UF: 12 · Guardia: Gabi Guardia' },
        { label: 'Filas', value: '4' },
      ]);
    });

    test('un dato que el catálogo no conoce se muestra igual, con su nombre', async () => {
      expect(await factsOf({ algoNuevo: 'valor' })).toEqual([{ label: 'algoNuevo', value: 'valor' }]);
    });

    test('una UF corregida dice su número de antes y qué cambió', async () => {
      expect(await factsOf({ code: '12B', previousCode: '12', changed: ['code', 'block'] }, 'lot.update')).toEqual([
        { label: 'UF', value: '12B' },
        { label: 'Antes era la UF', value: '12' },
        { label: 'Qué cambió', value: 'Número de UF, Manzana' },
      ]);
    });

    test('el plan de SurPass se dice con su nombre, no con su código', async () => {
      expect(await factsOf({ plan: 'guardia', pricePerUnit: 1234.5 }, 'billing.plan_price')).toEqual([
        { label: 'Plan', value: 'Accesos y guardia' },
        { label: 'Precio por UF', value: '$ 1.234,50' },
      ]);
    });

    test('lo vacío no se muestra', async () => {
      expect(await factsOf({ reason: null, fields: [], plate: '' })).toEqual([]);
    });
  });

  describe('auditoría de la plataforma', () => {
    const MAY = { from: '2021-05-01', to: '2021-05-31' };
    const platform = (who: string, query: Record<string, string> = {}) => api().get('/platform/audit').query(query).set(as(who));

    beforeAll(async () => {
      await stored('organization.create', '2021-05-02T12:00:00Z', 'superAdmin', { name: 'Custodia Sur SRL' }, null);
      await stored('account.sessions_closed', '2021-05-03T12:00:00Z', 'guardA', {}, null);
      await stored('lot.create', '2021-05-04T12:00:00Z', 'adminA', {}, barrioA);
    });

    test('el super admin ve lo que se hizo sin barrio, lo más nuevo primero, en castellano', async () => {
      const res = await platform('superAdmin', MAY);
      expect(res.status).toBe(200);
      expect(actions(res)).toEqual(['account.sessions_closed', 'organization.create']);
      expect(res.body.entries[1]).toMatchObject({
        label: 'Creó una organización',
        actorName: expect.any(String),
        facts: [{ label: 'Nombre', value: 'Custodia Sur SRL' }],
      });
      expect(res.body.nextBefore).toBeNull();
    });

    test('filtra por quién lo hizo', async () => {
      expect(actions(await platform('superAdmin', { ...MAY, actor: 'gabi' }))).toEqual(['account.sessions_closed']);
    });

    test('filtra por tipo de acción y trae las acciones que hay para elegir', async () => {
      const res = await platform('superAdmin', { ...MAY, action: 'organization.create' });
      expect(actions(res)).toEqual(['organization.create']);
      const choices = res.body.actions as { id: string; label: string }[];
      expect(choices).toEqual(
        expect.arrayContaining([
          { id: 'organization.create', label: 'Creó una organización' },
          { id: 'account.sessions_closed', label: expect.any(String) },
        ]),
      );
      // Solo acciones de la plataforma: lo de un barrio no se ofrece.
      expect(choices.map((c) => c.id)).not.toContain('lot.create');
      const labels = choices.map((c) => c.label);
      expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'es')));
    });

    test('el alta de un barrio también queda en la auditoría de la plataforma', async () => {
      const name = `Barrio Nuevo ${Date.now()}`;
      const created = await api().post('/communities').set(as('superAdmin')).send({ name, kind: 'country' });
      expect(created.status).toBe(201);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
      const res = await platform('superAdmin', { from: today, to: today, action: 'community.create' });
      expect(res.status).toBe(200);
      const entry = (res.body.entries as Entry[]).find((e) => e.facts.some((f) => f.value === name));
      expect(entry).toMatchObject({ label: 'Creó un barrio' });
      // Y sigue en la del barrio, como siempre.
      const own = await db.withCommunity(created.body.id, async (tx) =>
        (await tx.query("select count(*)::int as n from audit_log where action = 'community.create' and community_id = $1", [created.body.id])).rows[0].n,
      );
      expect(own).toBe(1);
    });

    test('una acción que no existe se rechaza', async () => {
      expect((await platform('superAdmin', { ...MAY, action: 'algo.raro' })).status).toBe(400);
    });

    test.each(['adminA', 'chiefA', 'guardA', 'ownerA'])('%s no la ve', async (who) => {
      expect((await platform(who, MAY)).status).toBe(403);
    });

    test('sin sesión no hay auditoría de la plataforma', async () => {
      expect((await api().get('/platform/audit').query(MAY)).status).toBe(401);
    });
  });

  describe('catálogo', () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [],
      );

    test('cada acción que la API audita tiene su descripción en castellano', () => {
      const written = new Set<string>();
      for (const file of sources(join(__dirname, '../src'))) {
        for (const match of readFileSync(file, 'utf8').matchAll(/\baction: '([a-z_]+\.[a-z_]+)'/g)) written.add(match[1]);
      }
      expect(written.size).toBeGreaterThan(30);
      const missing = [...written].filter((action) => !(action in AUDIT_CATALOG));
      expect(missing).toEqual([]);
    });

    test('cada dato que la API guarda en el detalle tiene su nombre en castellano', () => {
      const keys = new Set<string>();
      for (const file of sources(join(__dirname, '../src'))) {
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(/\bdetail: \{/g)) {
          let depth = 1;
          let at = match.index + match[0].length;
          const start = at;
          while (depth > 0 && at < text.length) {
            if (text[at] === '{') depth++;
            if (text[at] === '}') depth--;
            at++;
          }
          // Los datos de primer nivel y los de un objeto que se esparce con condición.
          for (const key of text.slice(start, at - 1).matchAll(/(?:^|[{,]\s*)([a-zA-Z]+)(?=\s*[:,}]|\s*$)/g)) keys.add(key[1]);
        }
      }
      expect(keys.size).toBeGreaterThan(60);
      const missing = [...keys].filter((key) => !(key in DETAIL_KEYS));
      expect(missing).toEqual([]);
    });

    test('las descripciones no repiten el código de la acción', () => {
      for (const [action, { label }] of Object.entries(AUDIT_CATALOG)) {
        expect(label).not.toContain(action);
        expect(label.length).toBeGreaterThan(5);
      }
    });
  });
});
