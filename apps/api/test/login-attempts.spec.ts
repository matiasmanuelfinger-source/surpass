import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { loginKey } from '../src/auth/login-attempts';
import { Database } from '../src/db/database';
import { TEST_JWT_SECRET, TestUser, appDatabase, createCommunity, createTestApp, createUser, ownerPool, unique } from './helpers';

/**
 * Límite de intentos de ingreso: cinco contraseñas mal seguidas para el mismo correo frenan el
 * ingreso de ese correo por 15 minutos. Es lo que impide probar contraseñas de a miles.
 */
describe('límite de intentos de ingreso', () => {
  let app: INestApplication;
  let db: Database;
  let owner: Pool;
  let barrio: string;

  const BLOCKED = 'Demasiados intentos fallidos. Esperá 15 minutos y probá de nuevo.';
  const attempt = (email: string, password: string) =>
    request(app.getHttpServer()).post('/auth/login').send({ email, password });
  const fail = async (email: string, times: number) => {
    for (let i = 0; i < times; i++) expect((await attempt(email, 'clave-equivocada')).status).toBe(401);
  };
  const newGuard = () => createUser(db, { role: 'guard', communityId: barrio });
  /**
   * Hace de cuenta que pasó el tiempo: corre hacia atrás los intentos guardados de ese correo. Solo
   * los de ese correo: otras suites corren a la vez y correr los suyos les levantaba el freno.
   */
  const letPass = (email: string, minutes: number) =>
    owner.query(`update login_attempts set at = at - make_interval(mins => $2) where email_hash = $1`, [
      loginKey(email, TEST_JWT_SECRET),
      minutes,
    ]);
  // Se cuentan solo los de ese correo: otras suites corren a la vez y también anotan intentos.
  const attemptsStored = async (email: string) =>
    (
      await owner.query('select count(*)::int as n from login_attempts where email_hash = $1', [
        loginKey(email, TEST_JWT_SECRET),
      ])
    ).rows[0].n as number;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    owner = ownerPool();
    barrio = await createCommunity(db);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await owner.end();
  });

  test('al quinto intento fallido el correo queda frenado, aunque después llegue la contraseña correcta', async () => {
    const guard = await newGuard();
    await fail(guard.email, 5);
    const sixth = await attempt(guard.email, 'clave-equivocada');
    expect(sixth.status).toBe(429);
    expect(sixth.body.message).toBe(BLOCKED);
    const right = await attempt(guard.email, guard.password);
    expect(right.status).toBe(429);
    expect(right.body.accessToken).toBeUndefined();
  });

  test('con cuatro intentos fallidos todavía se puede ingresar', async () => {
    const guard = await newGuard();
    await fail(guard.email, 4);
    expect((await attempt(guard.email, guard.password)).status).toBe(200);
  });

  test('un ingreso correcto pone la cuenta en cero', async () => {
    const guard = await newGuard();
    await fail(guard.email, 4);
    expect((await attempt(guard.email, guard.password)).status).toBe(200);
    await fail(guard.email, 4);
    expect((await attempt(guard.email, guard.password)).status).toBe(200);
  });

  test('pasados los 15 minutos se puede volver a ingresar', async () => {
    const guard = await newGuard();
    await fail(guard.email, 5);
    await letPass(guard.email, 14);
    expect((await attempt(guard.email, guard.password)).status).toBe(429);
    await letPass(guard.email, 2);
    expect((await attempt(guard.email, guard.password)).status).toBe(200);
  });

  test('insistir mientras está frenado no alarga la espera', async () => {
    const guard = await newGuard();
    await fail(guard.email, 5);
    expect(await attemptsStored(guard.email)).toBe(5);
    for (let i = 0; i < 3; i++) expect((await attempt(guard.email, 'clave-equivocada')).status).toBe(429);
    expect(await attemptsStored(guard.email)).toBe(5);
    await letPass(guard.email, 16);
    expect((await attempt(guard.email, guard.password)).status).toBe(200);
  });

  test('el freno es por correo, sin distinguir mayúsculas ni espacios, y no toca a otra cuenta', async () => {
    const guard = await newGuard();
    const other = await newGuard();
    await fail(guard.email, 2);
    await fail(guard.email.toUpperCase(), 2);
    await fail(`  ${guard.email} `, 1);
    expect((await attempt(guard.email, guard.password)).status).toBe(429);
    expect((await attempt(other.email, other.password)).status).toBe(200);
  });

  test('un correo que no existe se frena igual, para no revelar qué cuentas hay', async () => {
    const email = `${unique('nadie')}@example.com`;
    await fail(email, 5);
    const res = await attempt(email, 'clave-equivocada');
    expect(res.status).toBe(429);
    expect(res.body.message).toBe(BLOCKED);
  });

  test('una cuenta desactivada también junta intentos', async () => {
    const inactive = await createUser(db, { role: 'guard', communityId: barrio, isActive: false });
    for (let i = 0; i < 5; i++) expect((await attempt(inactive.email, inactive.password)).status).toBe(401);
    expect((await attempt(inactive.email, inactive.password)).status).toBe(429);
  });

  test('de cada intento se guarda una huella del correo, nunca lo que se escribió', async () => {
    const typed = `${unique('Secreta-Escrita-En-El-Correo')}@example.com`;
    await fail(typed, 1);
    const { rows } = await owner.query('select row_to_json(a)::text as row from login_attempts a');
    expect(rows.length).toBeGreaterThan(0);
    for (const { row } of rows) expect(row.toLowerCase()).not.toContain(typed.toLowerCase());
  });

  test('el freno queda en la auditoría de la cuenta, una sola vez', async () => {
    const guard: TestUser = await newGuard();
    await fail(guard.email, 5);
    await attempt(guard.email, 'clave-equivocada');
    await attempt(guard.email, guard.password);
    const { rows } = await owner.query(
      `select actor_user_id, community_id, entity, entity_id, detail from audit_log where action = 'auth.login_blocked' and entity_id = $1`,
      [guard.id],
    );
    expect(rows).toEqual([
      { actor_user_id: null, community_id: null, entity: 'user', entity_id: guard.id, detail: { failedAttempts: 5, minutes: 15 } },
    ]);
  });

  test('los intentos de hace más de un día se limpian solos', async () => {
    const old = `${unique('viejo')}@example.com`;
    await fail(old, 2);
    await letPass(old, 25 * 60);
    expect(await attemptsStored(old)).toBe(2);
    await fail(`${unique('nuevo')}@example.com`, 1);
    expect(await attemptsStored(old)).toBe(0);
  });

  test.each([
    ['una contraseña de más de 200 caracteres', { email: 'alguien@example.com', password: 'x'.repeat(201) }],
    ['un correo de más de 320 caracteres', { email: `${'x'.repeat(320)}@example.com`, password: 'una-clave' }],
  ])('rechaza %s sin contarlo como intento', async (_what, body) => {
    const before = await attemptsStored(body.email);
    const res = await request(app.getHttpServer()).post('/auth/login').send(body);
    expect(res.status).toBe(400);
    expect(await attemptsStored(body.email)).toBe(before);
  });

  test('la API no puede cambiar la fecha de un intento guardado', async () => {
    await fail(`${unique('fijo')}@example.com`, 1);
    await expect(db.query(`update login_attempts set at = now() - interval '1 hour'`)).rejects.toThrow(/permission denied|permiso denegado/);
  });
});
