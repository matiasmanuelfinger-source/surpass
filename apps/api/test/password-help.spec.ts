import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * «Olvidé mi contraseña» desde el ingreso: la persona escribe su correo y la administración de su
 * barrio ve el pedido en Usuarios, para generarle el enlace y mandárselo. La respuesta es siempre
 * la misma, exista o no la cuenta, así no se puede averiguar qué correos tienen cuenta.
 */
describe('olvidé mi contraseña', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let otroBarrio: string;
  let admin: TestUser;
  let otroAdmin: TestUser;

  const SAME = {
    message:
      'Si ese correo tiene una cuenta, la administración de tu barrio ya sabe que pediste cambiar la contraseña. Te va a mandar un enlace.',
  };
  const api = () => request(app.getHttpServer());
  const ask = (email: string) => api().post('/auth/password-help').send({ email });
  const members = async (who: TestUser, community = barrio) =>
    (
      await api()
        .get(`/communities/${community}/members`)
        .set({ Authorization: `Bearer ${await login(app, who)}` })
        .expect(200)
    ).body as { userId: string; passwordHelpAt: string | null }[];
  const helpOf = async (user: TestUser, who = admin, community = barrio) =>
    (await members(who, community)).find((m) => m.userId === user.id)?.passwordHelpAt;
  const rows = (community: string, userId: string) =>
    db.withCommunity(community, async (tx) =>
      (await tx.query('select id from password_help_requests where user_id = $1', [userId])).rows,
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db);
    otroBarrio = await createCommunity(db);
    admin = await createUser(db, { role: 'community_admin', communityId: barrio });
    otroAdmin = await createUser(db, { role: 'community_admin', communityId: otroBarrio });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('un correo sin cuenta recibe la misma respuesta y no deja nada', async () => {
    const res = await ask('nadie.' + Date.now() + '@example.com').expect(202);
    expect(res.body).toEqual(SAME);
  });

  test('la administración ve el pedido en Usuarios y queda en la auditoría del barrio', async () => {
    const guard = await createUser(db, { role: 'guard', communityId: barrio });
    expect(await helpOf(guard)).toBeNull();
    const res = await ask(` ${guard.email.toUpperCase()} `).expect(202);
    expect(res.body).toEqual(SAME);
    expect(await helpOf(guard)).toEqual(expect.any(String));
    const audit = await db.withCommunity(barrio, async (tx) =>
      (
        await tx.query("select actor_user_id from audit_log where action = 'account.password_help' and entity_id = $1", [
          guard.id,
        ])
      ).rows,
    );
    expect(audit).toEqual([{ actor_user_id: null }]);
  });

  test('pedirlo de nuevo enseguida no suma otro pedido', async () => {
    const guard = await createUser(db, { role: 'guard', communityId: barrio });
    await ask(guard.email).expect(202);
    await ask(guard.email).expect(202);
    expect(await rows(barrio, guard.id)).toHaveLength(1);
  });

  test('al generarle el enlace, el pedido queda atendido', async () => {
    const guard = await createUser(db, { role: 'guard', communityId: barrio });
    await ask(guard.email).expect(202);
    await api()
      .post(`/communities/${barrio}/members/${guard.id}/password-reset-link`)
      .set({ Authorization: `Bearer ${await login(app, admin)}` })
      .expect(201);
    expect(await helpOf(guard)).toBeNull();
  });

  test('lo ve solo el barrio donde la persona tiene su rol', async () => {
    const guard = await createUser(db, { role: 'guard', communityId: barrio });
    await ask(guard.email).expect(202);
    expect(await rows(otroBarrio, guard.id)).toHaveLength(0);
    expect((await members(otroAdmin, otroBarrio)).some((m) => m.userId === guard.id)).toBe(false);
  });

  test('un correo mal escrito se rechaza', async () => {
    await ask('no es un correo').expect(400);
  });
});
