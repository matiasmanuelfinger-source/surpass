import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AUDIT_CATALOG } from '../src/audit/audit-catalog';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

describe('registro de auditoría', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Entry = { id: string; at: string; action: string; label: string; area: string; actorName: string | null; detail: Record<string, unknown> };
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

    test('las descripciones no repiten el código de la acción', () => {
      for (const [action, { label }] of Object.entries(AUDIT_CATALOG)) {
        expect(label).not.toContain(action);
        expect(label.length).toBeGreaterThan(5);
      }
    });
  });
});
