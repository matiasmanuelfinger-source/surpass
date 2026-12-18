import { INestApplication } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TEST_JWT_SECRET, TestUser, appDatabase, createCommunity, createTestApp, createUser, login, ownerPool } from './helpers';

/**
 * Salir cierra la sesión en el servidor: el token deja de servir aunque alguien lo haya copiado.
 * Sin esto, "Salir" solo borraba la cookie del navegador y el token valía hasta vencer.
 */
describe('cierre de sesión', () => {
  let app: INestApplication;
  let db: Database;
  let owner: Pool;
  let guard: TestUser;

  const me = (token: string) => request(app.getHttpServer()).get('/me').set('Authorization', `Bearer ${token}`);
  const logout = (token?: string) => {
    const req = request(app.getHttpServer()).post('/auth/logout');
    return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    owner = ownerPool();
    guard = await createUser(db, { role: 'guard', communityId: await createCommunity(db) });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await owner.end();
  });

  test('después de salir, el token deja de servir', async () => {
    const token = await login(app, guard);
    expect((await me(token)).status).toBe(200);
    const res = await logout(token);
    expect(res.status).toBe(204);
    const after = await me(token);
    expect(after.status).toBe(401);
    expect(after.body.message).toBe('Sesión inválida o vencida');
  });

  test('salir de una sesión no cierra las otras de la misma persona', async () => {
    const atThePost = await login(app, guard);
    const onThePhone = await login(app, guard);
    expect((await logout(atThePost)).status).toBe(204);
    expect((await me(atThePost)).status).toBe(401);
    expect((await me(onThePhone)).status).toBe(200);
  });

  test('después de salir se puede volver a ingresar', async () => {
    expect((await logout(await login(app, guard))).status).toBe(204);
    expect((await me(await login(app, guard))).status).toBe(200);
  });

  test('salir sin sesión, o con una ya cerrada, responde 401', async () => {
    expect((await logout()).status).toBe(401);
    const token = await login(app, guard);
    await logout(token);
    expect((await logout(token)).status).toBe(401);
  });

  test('de la sesión cerrada se guarda su identificador, no el token', async () => {
    const token = await login(app, guard);
    await logout(token);
    const { rows } = await owner.query('select row_to_json(r)::text as row from revoked_sessions r');
    expect(rows.length).toBeGreaterThan(0);
    for (const { row } of rows) {
      expect(row).not.toContain(token);
      expect(row).not.toContain(token.split('.')[2]);
    }
  });

  test('las sesiones cerradas que ya vencieron se limpian solas', async () => {
    await owner.query(
      `insert into revoked_sessions (token_id, expires_at) values (gen_random_uuid(), now() - interval '1 minute')`,
    );
    await logout(await login(app, guard));
    const { rows } = await owner.query('select count(*)::int as n from revoked_sessions where expires_at < now()');
    expect(rows[0].n).toBe(0);
  });

  test('un token sin identificador de sesión no sirve: no se podría cerrar', async () => {
    const loose = jwt.sign({ sub: guard.id }, TEST_JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
    expect((await me(loose)).status).toBe(401);
  });

  test('un identificador que no es válido no rompe nada: el token no sirve', async () => {
    const odd = jwt.sign({ sub: guard.id, jti: "x'; drop table users; --" }, TEST_JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
    expect((await me(odd)).status).toBe(401);
  });

  test('la API no puede reabrir una sesión cerrada que sigue vigente', async () => {
    const token = await login(app, guard);
    await logout(token);
    await expect(db.query('update revoked_sessions set expires_at = now()')).rejects.toThrow(/permission denied|permiso denegado/);
    // Borrar solo alcanza a las vencidas: la que se acaba de cerrar sigue ahí.
    await db.query(['delete', 'from revoked_sessions'].join(' '));
    expect((await me(token)).status).toBe(401);
  });
});
