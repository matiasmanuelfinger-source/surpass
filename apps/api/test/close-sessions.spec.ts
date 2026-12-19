import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { Database } from '../src/db/database';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createTestApp,
  createUser,
  login,
  ownerPool,
} from './helpers';

/**
 * Cerrar todas las sesiones de una persona sin cambiarle la contraseña: lo hace quien la
 * administra (un teléfono perdido, un guardia que dejó el puesto abierto) o la propia persona
 * desde Mi cuenta. Y la sesión del puesto se cierra sola al cerrar el turno, así el que llega
 * no hereda la del que se va.
 */
describe('cierre de todas las sesiones', () => {
  let app: INestApplication;
  let db: Database;
  let owner: Pool;
  let barrio: string;
  let otroBarrio: string;
  let admin: TestUser;
  let jefe: TestUser;
  let superAdmin: TestUser;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => api().get('/me').set(bearer(token));
  const closeAll = async (who: TestUser, userId: string, community = barrio) =>
    api()
      .post(`/communities/${community}/members/${userId}/close-sessions`)
      .set(bearer(await login(app, who)))
      .send();
  const audits = async (action: string, entityId: string, community?: string) => {
    const sql = 'select actor_user_id, community_id from audit_log where action = $1 and entity_id = $2';
    if (!community) return (await owner.query(sql, [action, entityId])).rows;
    return db.withCommunity(community, async (tx) => (await tx.query(sql, [action, entityId])).rows);
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    owner = ownerPool();
    barrio = await createCommunity(db);
    otroBarrio = await createCommunity(db);
    admin = await createUser(db, { role: 'community_admin', communityId: barrio });
    jefe = await createUser(db, { role: 'security_chief', communityId: barrio });
    superAdmin = await createUser(db, { role: 'super_admin' });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await owner.end();
  });

  describe('quien administra a la persona', () => {
    test('el administrador cierra todas las sesiones de un guardia y queda en la auditoría del barrio', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const atThePost = await login(app, guard);
      const onThePhone = await login(app, guard);
      const res = await closeAll(admin, guard.id);
      expect(res.status).toBe(204);
      expect((await me(atThePost)).status).toBe(401);
      expect((await me(onThePhone)).status).toBe(401);
      expect(await audits('member.sessions_closed', guard.id, barrio)).toEqual([
        { actor_user_id: admin.id, community_id: barrio },
      ]);
    });

    test('la contraseña no cambia: la persona vuelve a ingresar con la misma', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      expect((await closeAll(admin, guard.id)).status).toBe(204);
      expect((await me(await login(app, guard))).status).toBe(200);
    });

    test('el jefe de seguridad cierra las sesiones de un guardia, pero no las de la administración', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      expect((await closeAll(jefe, guard.id)).status).toBe(204);
      const staff = await createUser(db, { role: 'community_staff', communityId: barrio });
      const res = await closeAll(jefe, staff.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo podés cerrar las sesiones del personal de guardia');
    });

    test('un guardia no puede cerrar las sesiones de nadie', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const other = await createUser(db, { role: 'guard', communityId: barrio });
      expect((await closeAll(guard, other.id)).status).toBe(403);
    });

    test('el administrador de otro barrio no alcanza a la gente de este', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const otroAdmin = await createUser(db, { role: 'community_admin', communityId: otroBarrio });
      expect((await closeAll(otroAdmin, guard.id)).status).toBe(403);
      const res = await closeAll(otroAdmin, guard.id, otroBarrio);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Esa persona no es usuaria de este barrio');
      const token = await login(app, guard);
      expect((await me(token)).status).toBe(200);
    });

    test('las propias se cierran desde Mi cuenta, no desde la lista de usuarios', async () => {
      const res = await closeAll(admin, admin.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa es tu cuenta: cerrá tus sesiones desde Mi cuenta.');
    });

    test('una cuenta sin activar no tiene sesiones para cerrar', async () => {
      const { rows } = await db.query<{ id: string }>(
        "insert into users (email, full_name) values ($1, 'Sin Activar') returning id",
        [`sin-activar-${Date.now()}@example.com`],
      );
      await owner.query(
        "insert into role_assignments (user_id, role, scope, community_id) values ($1, 'guard', 'community', $2)",
        [rows[0].id, barrio],
      );
      const res = await closeAll(admin, rows[0].id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa cuenta todavía no está activada: no tiene sesiones abiertas.');
    });

    test('con roles en otro barrio, solo el soporte de SurPass le cierra las sesiones', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      await owner.query(
        "insert into role_assignments (user_id, role, scope, community_id) values ($1, 'guard', 'community', $2)",
        [guard.id, otroBarrio],
      );
      const res = await closeAll(admin, guard.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Esa persona tiene roles fuera de este barrio. Pedile el cierre de sesiones al soporte de SurPass.',
      );
      const token = await login(app, guard);
      expect((await closeAll(superAdmin, guard.id)).status).toBe(204);
      expect((await me(token)).status).toBe(401);
    });
  });

  describe('desde Mi cuenta', () => {
    const closeMine = (token: string) => api().post('/auth/logout-all').set(bearer(token)).send();

    test('cierra todas mis sesiones, también la que lo pidió, y queda en la auditoría', async () => {
      const staff = await createUser(db, { role: 'community_staff', communityId: barrio });
      const here = await login(app, staff);
      const there = await login(app, staff);
      expect((await closeMine(here)).status).toBe(204);
      expect((await me(here)).status).toBe(401);
      expect((await me(there)).status).toBe(401);
      expect(await audits('account.sessions_closed', staff.id)).toEqual([
        { actor_user_id: staff.id, community_id: null },
      ]);
    });

    test('después se vuelve a ingresar con la misma contraseña', async () => {
      const staff = await createUser(db, { role: 'community_staff', communityId: barrio });
      expect((await closeMine(await login(app, staff))).status).toBe(204);
      expect((await me(await login(app, staff))).status).toBe(200);
    });

    test('sin sesión no hay nada que cerrar', async () => {
      expect((await api().post('/auth/logout-all').send()).status).toBe(401);
    });
  });

  describe('al cerrar el turno', () => {
    let post: string;

    beforeAll(async () => {
      const gate = await createGate(db, barrio, 'Acceso principal');
      const { rows } = await db.withCommunity(barrio, (tx) =>
        tx.query<{ id: string }>(
          "insert into guard_posts (community_id, gate_id, name) values ($1, $2, 'Garita') returning id",
          [barrio, gate],
        ),
      );
      post = rows[0].id;
    });

    const shifts = (token: string) => `/communities/${barrio}/shifts`;

    test('la sesión con la que se cerró el turno deja de servir; la del teléfono sigue', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const atThePost = await login(app, guard);
      const onThePhone = await login(app, guard);
      await api().post(shifts(atThePost)).set(bearer(atThePost)).send({ guardPostId: post }).expect(201);
      const res = await api()
        .post(`${shifts(atThePost)}/current/close`)
        .set(bearer(atThePost))
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.summary).toBeDefined();
      expect((await me(atThePost)).status).toBe(401);
      expect((await me(onThePhone)).status).toBe(200);
    });

    test('si el turno no se pudo cerrar, la sesión sigue', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const token = await login(app, guard);
      const res = await api()
        .post(`${shifts(token)}/current/close`)
        .set(bearer(token))
        .send({});
      expect(res.status).toBe(409);
      expect((await me(token)).status).toBe(200);
    });

    test('el que llega ingresa con su cuenta y toma el turno', async () => {
      const saliente = await createUser(db, { role: 'guard', communityId: barrio });
      const entrante = await createUser(db, { role: 'guard', communityId: barrio });
      const first = await login(app, saliente);
      await api().post(shifts(first)).set(bearer(first)).send({ guardPostId: post }).expect(201);
      await api()
        .post(`${shifts(first)}/current/close`)
        .set(bearer(first))
        .send({})
        .expect(200);
      const second = await login(app, entrante);
      await api().post(shifts(second)).set(bearer(second)).send({ guardPostId: post }).expect(201);
    });
  });
});
