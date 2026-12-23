import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

describe('comunicados', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Body = Record<string, unknown>;
  type Managed = { id: string; title: string; state: string; reads: number; withdrawn: { by: string; at: string } | null; publishAt: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}/announcements`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  const NOTICE = { title: 'Corte de agua el jueves', body: 'El jueves de 9 a 12 no va a haber agua en el sector norte.' };
  const publish = (who: string, body: Body = NOTICE, barrio = barrioA) => api().post(base(barrio)).set(as(who)).send(body);
  const published = async (body: Body = NOTICE) => {
    const res = await publish('adminA', body);
    expect(res.status).toBe(201);
    return res.body as Managed;
  };
  const feed = (who: string, barrio = barrioA) => api().get(base(barrio)).set(as(who));
  const summary = (who: string, barrio = barrioA) => api().get(`${base(barrio)}/summary`).set(as(who));
  const manage = (who: string, barrio = barrioA) => api().get(`${base(barrio)}/manage`).set(as(who));
  const markRead = (who: string, id: string, barrio = barrioA) => api().post(`${base(barrio)}/${id}/read`).set(as(who));
  const readsOf = (who: string, id: string, barrio = barrioA) => api().get(`${base(barrio)}/${id}/reads`).set(as(who));
  const withdraw = (who: string, id: string, barrio = barrioA) => api().post(`${base(barrio)}/${id}/withdraw`).set(as(who));
  const idsOf = (res: { body: { announcements: { id: string }[] } }) => res.body.announcements.map((a) => a.id);
  const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();

  /** Comunicado cargado directo en la base, para ponerle fechas pasadas. */
  const stored = async (title: string, createdAt: Date, publishAt = createdAt, barrio = barrioA) =>
    (
      await sql(
        barrio,
        `insert into announcements (community_id, author_user_id, author_name, title, body, created_at, publish_at)
         values ($1, $2, 'Administración', $3, 'Texto del comunicado.', $4, $5) returning id`,
        [barrio, users.adminA.id, title, createdAt, publishAt],
      )
    )[0].id;
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

  const auditOf = async (action: string, entityId: string) =>
    sql<{ actor_user_id: string | null; detail: Record<string, unknown> }>(
      barrioA,
      'select actor_user_id, detail from audit_log where action = $1 and entity_id = $2',
      [action, entityId],
    );

  /** Vecino con cuenta: rol en el barrio, persona en el padrón y vínculo vigente con una UF. */
  const resident = async (name: string, fullName: string, lotCode: string, role: 'owner' | 'cohabitant' | 'tenant' = 'owner', barrio = barrioA) => {
    users[name] = await createUser(db, { role, communityId: barrio });
    await db.query('update users set full_name = $2 where id = $1', [users[name].id, fullName]);
    tokens[name] = await login(app, users[name]);
    const lot =
      (await sql(barrio, 'select id from lots where code = $1', [lotCode]))[0]?.id ??
      (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, lotCode]))[0].id;
    const person = (
      await sql(barrio, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [barrio, fullName, users[name].id])
    )[0].id;
    await sql(barrio, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4) returning id', [barrio, lot, person, role]);
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Comunicados' });
    barrioB = await createCommunity(db);

    Object.assign(users, {
      superAdmin: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    await db.query('update users set full_name = $2 where id = $1', [users.adminA.id, 'Alma Administradora']);
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident('ana', 'Ana Gómez', '12');
    await resident('beto', 'Beto Gómez', '12', 'cohabitant');
    await resident('carla', 'Carla Ruiz', '15', 'tenant');
    await resident('ownerB', 'Olga de Otro Barrio', '1', 'owner', barrioB);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('publicar', () => {
    test('la administración publica un comunicado y queda a su nombre, visible desde ese momento', async () => {
      const res = await publish('adminA');
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        title: NOTICE.title,
        body: NOTICE.body,
        authorName: 'Alma Administradora',
        createdAt: expect.any(String),
        publishAt: res.body.createdAt,
        state: 'published',
        withdrawn: null,
        reads: 0,
        attachment: null,
      });
      expect(idsOf(await feed('ana'))).toContain(res.body.id);
    });

    test('también publica el personal de la administración', async () => {
      expect((await publish('staffA')).status).toBe(201);
    });

    test.each(['guardA', 'chiefA', 'ana', 'superAdmin', 'adminB'])('%s no puede publicar en el barrio', async (who) => {
      expect((await publish(who)).status).toBe(403);
    });

    test('sin sesión no se publica', async () => {
      expect((await api().post(base()).send(NOTICE)).status).toBe(401);
    });

    test.each([
      ['sin título', { ...NOTICE, title: '   ' }],
      ['con un título de más de 120 caracteres', { ...NOTICE, title: 'x'.repeat(121) }],
      ['sin texto', { ...NOTICE, body: '' }],
      ['con más de 5000 caracteres', { ...NOTICE, body: 'x'.repeat(5001) }],
      ['con un campo que no existe', { ...NOTICE, pinned: true }],
      ['con una fecha que no es una fecha', { ...NOTICE, publishAt: 'mañana' }],
    ])('rechaza un comunicado %s', async (_caso, body) => {
      expect((await publish('adminA', body)).status).toBe(400);
    });

    test('el título y el texto se guardan sin espacios de sobra', async () => {
      const res = await publish('adminA', { title: '  Poda de árboles  ', body: '\n El lunes se poda la calle 3. \n' });
      expect(res.body).toMatchObject({ title: 'Poda de árboles', body: 'El lunes se poda la calle 3.' });
    });

    test('publicar queda en la auditoría', async () => {
      const made = await published();
      expect(await auditOf('announcement.create', made.id)).toEqual([{ actor_user_id: users.adminA.id, detail: { scheduled: false } }]);
    });
  });

  describe('programar', () => {
    test('un comunicado programado no lo ven los vecinos hasta su fecha', async () => {
      const publishAt = inFuture(3 * 86_400_000);
      const res = await publish('adminA', { ...NOTICE, title: 'Asamblea de marzo', publishAt });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'scheduled', publishAt });
      expect(idsOf(await feed('ana'))).not.toContain(res.body.id);
      expect(idsOf(await manage('adminA'))).toContain(res.body.id);
      expect((await markRead('ana', res.body.id)).status).toBe(404);
      expect(await auditOf('announcement.create', res.body.id)).toEqual([
        { actor_user_id: users.adminA.id, detail: { scheduled: true, publishAt } },
      ]);
    });

    test('llegada su fecha, el comunicado programado aparece solo y con esa fecha', async () => {
      const due = daysAgo(1);
      const id = await stored('Programado que ya salió', daysAgo(3), due);
      const res = await feed('ana');
      const mine = res.body.announcements.find((a: { id: string }) => a.id === id);
      expect(mine.publishedAt).toBe(due.toISOString());
      const managed = (await manage('adminA')).body.announcements.find((a: Managed) => a.id === id);
      expect(managed.state).toBe('published');
    });

    test('no se programa para una fecha que ya pasó', async () => {
      const res = await publish('adminA', { ...NOTICE, publishAt: daysAgo(1).toISOString() });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Esa fecha ya pasó. Para publicarlo ahora, no le pongas fecha.');
    });

    test('no se programa a más de un año', async () => {
      const res = await publish('adminA', { ...NOTICE, publishAt: inFuture(366 * 86_400_000) });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Un comunicado se programa hasta con un año de anticipación.');
    });
  });

  describe('lo que ve el vecino', () => {
    test('ve los comunicados publicados de su barrio, lo más nuevo primero, sin datos de la administración', async () => {
      const old = await stored('Comunicado viejo', daysAgo(20));
      const recent = await published({ ...NOTICE, title: 'El más nuevo' });
      const res = await feed('ana');
      expect(res.status).toBe(200);
      const ids = idsOf(res);
      expect(ids[0]).toBe(recent.id);
      expect(ids.indexOf(old)).toBeGreaterThan(ids.indexOf(recent.id));
      expect(res.body.announcements[0]).toEqual({
        id: recent.id,
        title: 'El más nuevo',
        body: NOTICE.body,
        publishedAt: recent.publishAt,
        readAt: null,
        attachment: null,
      });
    });

    test.each(['ana', 'beto', 'carla'])('%s, como residente, lee los comunicados', async (who) => {
      expect((await feed(who)).status).toBe(200);
    });

    test.each(['guardA', 'chiefA', 'adminA', 'superAdmin'])('%s no usa la vista del vecino', async (who) => {
      expect((await feed(who)).status).toBe(403);
      expect((await summary(who)).status).toBe(403);
    });

    test('no ve los comunicados de otro barrio, ni entra a ese barrio', async () => {
      const ofB = await stored('Solo para el barrio B', daysAgo(1), daysAgo(1), barrioB);
      expect(idsOf(await feed('ana'))).not.toContain(ofB);
      expect((await feed('ana', barrioB)).status).toBe(403);
      expect(idsOf(await feed('ownerB', barrioB))).toEqual([ofB]);
      expect((await markRead('ana', ofB)).status).toBe(404);
    });

    test('la lista trae como mucho los 50 más nuevos', async () => {
      const barrio = await createCommunity(db);
      const owner = await createUser(db, { role: 'owner', communityId: barrio });
      const token = await login(app, owner);
      for (let i = 0; i < 52; i++) await stored(`Comunicado ${i}`, daysAgo(60 - i), daysAgo(60 - i), barrio);
      const res = await api().get(base(barrio)).set({ Authorization: `Bearer ${token}` });
      expect(res.body.announcements).toHaveLength(50);
      expect(res.body.announcements[0].title).toBe('Comunicado 51');
      expect(res.body.unread).toBe(52);
    });
  });

  describe('lecturas', () => {
    test('abrir un comunicado deja constancia de lectura, una sola por vecino', async () => {
      const made = await published({ ...NOTICE, title: 'Para leer' });
      const first = await markRead('ana', made.id);
      expect(first.status).toBe(200);
      expect(first.body).toEqual({ readAt: expect.any(String) });
      const again = await markRead('ana', made.id);
      expect(again.status).toBe(200);
      expect(again.body.readAt).toBe(first.body.readAt);

      const mine = (await feed('ana')).body.announcements.find((a: { id: string }) => a.id === made.id);
      expect(mine.readAt).toBe(first.body.readAt);
      const forBeto = (await feed('beto')).body.announcements.find((a: { id: string }) => a.id === made.id);
      expect(forBeto.readAt).toBeNull();
      // La segunda vez no cambia nada: no suma otra constancia ni otra entrada de auditoría.
      expect(await auditOf('announcement.read', made.id)).toEqual([{ actor_user_id: users.ana.id, detail: {} }]);
    });

    test('la cuenta de sin leer baja a medida que el vecino abre los comunicados', async () => {
      const before = (await summary('carla')).body.unread as number;
      const made = await published({ ...NOTICE, title: 'Uno más para Carla' });
      const after = await summary('carla');
      expect(after.body.unread).toBe(before + 1);
      expect(after.body.latest).toEqual({ id: made.id, title: 'Uno más para Carla', publishedAt: made.publishAt, readAt: null });
      expect((await feed('carla')).body.unread).toBe(before + 1);
      await markRead('carla', made.id);
      expect((await summary('carla')).body.unread).toBe(before);
    });

    test('un barrio sin comunicados no tiene último ni sin leer', async () => {
      const barrio = await createCommunity(db);
      const owner = await createUser(db, { role: 'owner', communityId: barrio });
      const res = await api().get(`${base(barrio)}/summary`).set({ Authorization: `Bearer ${await login(app, owner)}` });
      expect(res.body).toEqual({ unread: 0, latest: null });
    });

    test.each(['adminA', 'staffA', 'guardA', 'superAdmin'])('%s no deja constancia de lectura: es de los vecinos', async (who) => {
      const made = await published();
      expect((await markRead(who, made.id)).status).toBe(403);
    });

    test('no se marca como leído un comunicado que no existe', async () => {
      expect((await markRead('ana', '00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await markRead('ana', 'no-es-un-id')).status).toBe(400);
    });

    test('la administración ve cuántos lo leyeron sobre el total de vecinos con cuenta', async () => {
      const made = await published({ ...NOTICE, title: 'Con lecturas' });
      await markRead('ana', made.id);
      await markRead('carla', made.id);
      const res = await manage('adminA');
      expect(res.status).toBe(200);
      expect(res.body.audience).toBe(3);
      expect(res.body.announcements.find((a: Managed) => a.id === made.id).reads).toBe(2);
    });

    test('un vecino sin contraseña o dado de baja no cuenta entre los que pueden leer', async () => {
      const before = (await manage('adminA')).body.audience as number;
      const pending = await createUser(db, { role: 'owner', communityId: barrioA });
      await db.query('update users set password_hash = null where id = $1', [pending.id]);
      await createUser(db, { role: 'tenant', communityId: barrioA, isActive: false });
      expect((await manage('adminA')).body.audience).toBe(before);
    });

    test('ve quién lo leyó y quién todavía no, con la UF de cada uno', async () => {
      const made = await published({ ...NOTICE, title: 'Quién lo leyó' });
      const read = await markRead('beto', made.id);
      const res = await readsOf('adminA', made.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        readers: [{ name: 'Beto Gómez', lots: ['12'], readAt: read.body.readAt }],
        pending: [
          { name: 'Ana Gómez', lots: ['12'] },
          { name: 'Carla Ruiz', lots: ['15'] },
        ],
      });
    });

    test.each(['ana', 'guardA', 'chiefA', 'superAdmin', 'adminB'])('%s no ve las lecturas ni la lista de la administración', async (who) => {
      const made = await published();
      expect((await readsOf(who, made.id)).status).toBe(403);
      expect((await manage(who)).status).toBe(403);
    });

    test('las lecturas de un comunicado de otro barrio no existen para esta administración', async () => {
      const ofB = await stored('Del barrio B', daysAgo(1), daysAgo(1), barrioB);
      expect((await readsOf('adminA', ofB)).status).toBe(404);
    });
  });

  describe('retirar', () => {
    test('un comunicado retirado deja de verse y queda marcado con quién lo retiró', async () => {
      const made = await published({ ...NOTICE, title: 'Con un error' });
      await markRead('ana', made.id);
      const res = await withdraw('staffA', made.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: made.id, state: 'withdrawn', withdrawn: { by: 'Usuario de Prueba', at: expect.any(String) }, reads: 1 });
      expect(idsOf(await feed('ana'))).not.toContain(made.id);
      expect((await markRead('beto', made.id)).status).toBe(404);
      const managed = (await manage('adminA')).body.announcements.find((a: Managed) => a.id === made.id);
      expect(managed.state).toBe('withdrawn');
      expect(await auditOf('announcement.withdraw', made.id)).toEqual([{ actor_user_id: users.staffA.id, detail: {} }]);
    });

    test('un comunicado retirado no cuenta entre los sin leer', async () => {
      const before = (await summary('beto')).body.unread as number;
      const made = await published({ ...NOTICE, title: 'Se retira enseguida' });
      expect((await summary('beto')).body.unread).toBe(before + 1);
      await withdraw('adminA', made.id);
      const after = await summary('beto');
      expect(after.body.unread).toBe(before);
      expect(after.body.latest?.id).not.toBe(made.id);
    });

    test('un comunicado programado se retira antes de que salga', async () => {
      const made = (await publish('adminA', { ...NOTICE, publishAt: inFuture(86_400_000) })).body as Managed;
      expect((await withdraw('adminA', made.id)).body.state).toBe('withdrawn');
    });

    test('no se retira dos veces', async () => {
      const made = await published();
      await withdraw('adminA', made.id);
      const res = await withdraw('adminA', made.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese comunicado ya está retirado.');
    });

    test.each(['ana', 'guardA', 'superAdmin', 'adminB'])('%s no puede retirar un comunicado del barrio', async (who) => {
      const made = await published();
      expect((await withdraw(who, made.id)).status).toBe(403);
    });

    test('no se retira un comunicado de otro barrio ni uno que no existe', async () => {
      const ofB = await stored('Del barrio B', daysAgo(1), daysAgo(1), barrioB);
      expect((await withdraw('adminA', ofB)).status).toBe(404);
      expect((await withdraw('adminA', '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    });
  });
});
