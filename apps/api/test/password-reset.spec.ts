import { INestApplication } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import request from 'supertest';
import { Database } from '../src/db/database';
import {
  TEST_JWT_SECRET,
  TestUser,
  appDatabase,
  createCommunity,
  createTestApp,
  createUser,
  login,
  ownerPool,
} from './helpers';

/**
 * Recuperar la contraseña de una cuenta ya activada: quien administra a esa persona genera un
 * enlace de un solo uso y se lo hace llegar. Con el enlace la persona elige una contraseña nueva,
 * y en ese momento se cierran todas sus sesiones abiertas.
 */
describe('recuperación de la contraseña', () => {
  let app: INestApplication;
  let db: Database;
  let owner: Pool;
  let barrio: string;
  let otroBarrio: string;
  let admin: TestUser;
  let otroAdmin: TestUser;
  let jefe: TestUser;
  let superAdmin: TestUser;

  const INVALID_LINK = 'El enlace no es válido o ya venció. Pedí uno nuevo a la administración.';
  const NEW_PASSWORD = 'una frase nueva y larga';

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const linkFor = async (who: TestUser, userId: string, community = barrio) =>
    api()
      .post(`/communities/${community}/members/${userId}/password-reset-link`)
      .set(bearer(await login(app, who)))
      .send();
  const reset = (token: string, password = NEW_PASSWORD) => api().post('/auth/reset-password').send({ token, password });
  const attempt = (email: string, password: string) => api().post('/auth/login').send({ email, password });
  const me = (token: string) => api().get('/me').set(bearer(token));
  const newGuard = (community = barrio) => createUser(db, { role: 'guard', communityId: community });
  /** Enlace recién generado por el administrador para esa persona. */
  const tokenFor = async (user: TestUser) => {
    const res = await linkFor(admin, user.id);
    expect(res.status).toBe(201);
    return res.body.token as string;
  };
  /** La auditoría de un barrio se lee dentro del barrio; la de la plataforma (sin barrio), suelta. */
  const audits = async (action: string, entityId: string, community?: string) => {
    const sql = 'select actor_user_id, community_id, detail from audit_log where action = $1 and entity_id = $2';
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
    otroAdmin = await createUser(db, { role: 'community_admin', communityId: otroBarrio });
    jefe = await createUser(db, { role: 'security_chief', communityId: barrio });
    superAdmin = await createUser(db, { role: 'super_admin' });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await owner.end();
  });

  describe('quién puede generar el enlace', () => {
    test('el administrador lo genera para un guardia de su barrio: vence en 24 horas y queda en la auditoría', async () => {
      const guard = await newGuard();
      const before = Date.now();
      const res = await linkFor(admin, guard.id);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: expect.any(String), emailedTo: null });
      const hours = (new Date(res.body.expiresAt).getTime() - before) / 3_600_000;
      expect(hours).toBeGreaterThan(23.9);
      expect(hours).toBeLessThan(24.1);
      expect(await audits('member.password_reset_link', guard.id, barrio)).toEqual([
        { actor_user_id: admin.id, community_id: barrio, detail: {} },
      ]);
    });

    test('sin sesión responde 401', async () => {
      const guard = await newGuard();
      const res = await api().post(`/communities/${barrio}/members/${guard.id}/password-reset-link`).send();
      expect(res.status).toBe(401);
    });

    test.each(['guard', 'shift_supervisor', 'community_staff', 'owner'] as const)(
      'un %s no puede generarlo',
      async (role) => {
        const guard = await newGuard();
        const who = await createUser(db, { role, communityId: barrio });
        expect((await linkFor(who, guard.id)).status).toBe(403);
      },
    );

    test('el administrador de otro barrio no puede, ni por su barrio ni por el ajeno', async () => {
      const guard = await newGuard();
      expect((await linkFor(otroAdmin, guard.id)).status).toBe(403);
      const porElSuyo = await linkFor(otroAdmin, guard.id, otroBarrio);
      expect(porElSuyo.status).toBe(404);
      expect(porElSuyo.body.message).toBe('Esa persona no es usuaria de este barrio');
    });

    test('el jefe de seguridad lo genera para la guardia, pero no para la administración', async () => {
      const guard = await newGuard();
      expect((await linkFor(jefe, guard.id)).status).toBe(201);
      const staff = await createUser(db, { role: 'community_staff', communityId: barrio });
      const res = await linkFor(jefe, staff.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo podés cambiar la contraseña del personal de guardia');
    });

    test('nadie genera el enlace de su propia cuenta', async () => {
      const res = await linkFor(admin, admin.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('No podés generar el enlace de tu propia cuenta. Pedíselo a otro administrador.');
    });

    test('para una cuenta sin activar responde 409 y manda al enlace de activación', async () => {
      const guard = await newGuard();
      await owner.query('update users set password_hash = null where id = $1', [guard.id]);
      const res = await linkFor(admin, guard.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa cuenta todavía no está activada. Generale el enlace de activación.');
    });

    test('si la persona tiene roles en otro barrio, solo el soporte de la plataforma puede', async () => {
      const guard = await newGuard();
      await owner.query(
        "insert into role_assignments (user_id, role, scope, community_id) values ($1, 'guard', 'community', $2)",
        [guard.id, otroBarrio],
      );
      const res = await linkFor(admin, guard.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Esa persona tiene roles fuera de este barrio. Pedile el cambio de contraseña al soporte de SurPass.',
      );
      expect((await linkFor(superAdmin, guard.id)).status).toBe(201);
    });

    test('en la base queda la huella del enlace, nunca el enlace', async () => {
      const guard = await newGuard();
      const token = await tokenFor(guard);
      const { rows } = await owner.query('select token_hash, purpose from account_activations where user_id = $1', [guard.id]);
      expect(rows).toHaveLength(1);
      expect(rows[0].purpose).toBe('password_reset');
      expect(rows[0].token_hash).not.toBe(token);
      expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    test('generar el enlace no cambia nada todavía: la contraseña actual sigue sirviendo', async () => {
      const guard = await newGuard();
      await tokenFor(guard);
      expect((await attempt(guard.email, guard.password)).status).toBe(200);
    });

    test('un enlace nuevo deja sin efecto al anterior', async () => {
      const guard = await newGuard();
      const first = await tokenFor(guard);
      const second = await tokenFor(guard);
      const old = await reset(first);
      expect(old.status).toBe(400);
      expect(old.body.message).toBe(INVALID_LINK);
      expect((await reset(second)).status).toBe(200);
    });
  });

  describe('elegir la contraseña nueva', () => {
    test('con el enlace, la contraseña nueva reemplaza a la anterior y queda en la auditoría', async () => {
      const guard = await newGuard();
      const res = await reset(await tokenFor(guard));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ email: guard.email });
      expect((await attempt(guard.email, guard.password)).status).toBe(401);
      expect((await attempt(guard.email, NEW_PASSWORD)).status).toBe(200);
      expect(await audits('account.password_reset', guard.id)).toEqual([
        { actor_user_id: guard.id, community_id: null, detail: {} },
      ]);
    });

    test('el enlace sirve una sola vez', async () => {
      const guard = await newGuard();
      const token = await tokenFor(guard);
      expect((await reset(token)).status).toBe(200);
      const again = await reset(token, 'otra frase distinta y larga');
      expect(again.status).toBe(400);
      expect(again.body.message).toBe(INVALID_LINK);
      expect((await attempt(guard.email, NEW_PASSWORD)).status).toBe(200);
    });

    test('un enlace vencido no sirve', async () => {
      const guard = await newGuard();
      const token = await tokenFor(guard);
      await owner.query("update account_activations set expires_at = now() - interval '1 minute' where user_id = $1", [guard.id]);
      const res = await reset(token);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(INVALID_LINK);
      expect((await attempt(guard.email, guard.password)).status).toBe(200);
    });

    test('un enlace inventado no sirve', async () => {
      const res = await reset('x'.repeat(43));
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(INVALID_LINK);
    });

    test('una contraseña corta se rechaza y el enlace sigue sirviendo', async () => {
      const guard = await newGuard();
      const token = await tokenFor(guard);
      const short = await reset(token, 'corta');
      expect(short.status).toBe(400);
      expect(short.body.errors).toEqual([{ field: 'password', message: 'La contraseña debe tener al menos 10 caracteres' }]);
      expect((await reset(token)).status).toBe(200);
    });

    test('si la cuenta fue desactivada, el enlace no sirve', async () => {
      const guard = await newGuard();
      const token = await tokenFor(guard);
      await owner.query('update users set is_active = false where id = $1', [guard.id]);
      const res = await reset(token);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(INVALID_LINK);
    });

    test('un enlace de cambio de contraseña no activa una cuenta, ni uno de activación cambia una contraseña', async () => {
      const guard = await newGuard();
      const resetToken = await tokenFor(guard);
      const asActivation = await api().post('/auth/activate').send({ token: resetToken, password: NEW_PASSWORD });
      expect(asActivation.status).toBe(400);

      const fresh = await newGuard();
      await owner.query('update users set password_hash = null where id = $1', [fresh.id]);
      const link = await api()
        .post(`/communities/${barrio}/members/${fresh.id}/activation-link`)
        .set(bearer(await login(app, admin)))
        .send();
      expect(link.status).toBe(201);
      const asReset = await reset(link.body.token);
      expect(asReset.status).toBe(400);
      expect(asReset.body.message).toBe(INVALID_LINK);
      // El enlace de activación no se gastó en el intento.
      expect((await api().post('/auth/activate').send({ token: link.body.token, password: NEW_PASSWORD })).status).toBe(200);
    });
  });

  test('un enlace de activación que quedó sin usar no cambia la contraseña de una cuenta ya activa', async () => {
    const guard = await newGuard();
    // Un enlace de activación guardado para una cuenta que ya tiene contraseña: no debería pasar,
    // pero si pasa, no tiene que servir para cambiarla.
    const token = 'enlace-de-activacion-que-quedo-suelto-0000';
    const { createHash } = await import('crypto');
    await owner.query(
      `insert into account_activations (user_id, token_hash, expires_at, purpose)
       values ($1, $2, now() + interval '1 hour', 'activation')`,
      [guard.id, createHash('sha256').update(token).digest('hex')],
    );
    const res = await reset(token);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(INVALID_LINK);
    expect((await attempt(guard.email, guard.password)).status).toBe(200);
  });

  describe('sesiones abiertas', () => {
    test('al cambiar la contraseña se cierran todas las sesiones de esa persona', async () => {
      const guard = await newGuard();
      const atThePost = await login(app, guard);
      const onThePhone = await login(app, guard);
      expect((await me(atThePost)).status).toBe(200);

      expect((await reset(await tokenFor(guard))).status).toBe(200);

      for (const old of [atThePost, onThePhone]) {
        const res = await me(old);
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Sesión inválida o vencida');
      }
      const fresh = await attempt(guard.email, NEW_PASSWORD);
      expect((await me(fresh.body.accessToken)).status).toBe(200);
    });

    test('no cierra las sesiones de los demás', async () => {
      const guard = await newGuard();
      const other = await newGuard();
      const otherSession = await login(app, other);
      expect((await reset(await tokenFor(guard))).status).toBe(200);
      expect((await me(otherSession)).status).toBe(200);
    });

    test('un token emitido antes de esta versión sigue sirviendo hasta que la persona cambia su contraseña', async () => {
      const guard = await newGuard();
      const legacy = jwt.sign({ sub: guard.id }, TEST_JWT_SECRET, {
        expiresIn: '1h',
        algorithm: 'HS256',
        jwtid: '11111111-1111-4111-8111-111111111111',
      });
      expect((await me(legacy)).status).toBe(200);
      expect((await reset(await tokenFor(guard))).status).toBe(200);
      expect((await me(legacy)).status).toBe(401);
    });

    test('un token no puede declarar otra versión de sesión que la que firmó el servidor', async () => {
      const guard = await newGuard();
      expect((await reset(await tokenFor(guard))).status).toBe(200);
      const forged = jwt.sign({ sub: guard.id, sv: 1 }, 'otro-secreto', {
        expiresIn: '1h',
        algorithm: 'HS256',
        jwtid: '22222222-2222-4222-8222-222222222222',
      });
      expect((await me(forged)).status).toBe(401);
    });
  });

  test('cambiar la contraseña levanta el freno por intentos fallidos', async () => {
    const guard = await newGuard();
    for (let i = 0; i < 5; i++) expect((await attempt(guard.email, 'clave-equivocada')).status).toBe(401);
    expect((await attempt(guard.email, guard.password)).status).toBe(429);

    expect((await reset(await tokenFor(guard))).status).toBe(200);
    expect((await attempt(guard.email, NEW_PASSWORD)).status).toBe(200);
  });
});
