import { INestApplication } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { hashPassword, verifyPassword } from '../src/auth/password';
import { Database } from '../src/db/database';
import { TEST_JWT_SECRET, TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

describe('contraseñas', () => {
  test('la misma contraseña produce hashes distintos y ninguno la contiene', async () => {
    const a = await hashPassword('Secreta-123');
    const b = await hashPassword('Secreta-123');
    expect(a).not.toEqual(b);
    expect(a).not.toContain('Secreta-123');
  });

  test('verifica la contraseña correcta y rechaza la incorrecta', async () => {
    const hash = await hashPassword('Secreta-123');
    expect(await verifyPassword('Secreta-123', hash)).toBe(true);
    expect(await verifyPassword('secreta-123', hash)).toBe(false);
  });

  test('un hash con formato desconocido no verifica', async () => {
    expect(await verifyPassword('lo-que-sea', 'no-es-un-hash')).toBe(false);
  });
});

describe('ingreso al sistema', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let guard: TestUser;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrio = await createCommunity(db);
    guard = await createUser(db, { role: 'guard', communityId: barrio });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la API no dice con qué está hecha', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  test('con correo y contraseña correctos devuelve un token', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: guard.email, password: guard.password });
    expect(res.status).toBe(200);
    expect(typeof res.body.accessToken).toBe('string');
  });

  test('el correo no distingue mayúsculas', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: guard.email.toUpperCase(), password: guard.password });
    expect(res.status).toBe(200);
  });

  test('con contraseña incorrecta responde 401', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: guard.email, password: 'otra-clave' });
    expect(res.status).toBe(401);
    expect(res.body.accessToken).toBeUndefined();
  });

  test('un correo inexistente responde igual que una contraseña incorrecta', async () => {
    const wrongPassword = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: guard.email, password: 'otra-clave' });
    const unknownEmail = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'nadie@example.com', password: 'otra-clave' });
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body).toEqual(wrongPassword.body);
  });

  test('un usuario desactivado no puede ingresar', async () => {
    const inactive = await createUser(db, { role: 'guard', communityId: barrio, isActive: false });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: inactive.email, password: inactive.password });
    expect(res.status).toBe(401);
  });

  test('un pedido sin correo o sin contraseña responde 400', async () => {
    const res = await request(app.getHttpServer()).post('/auth/login').send({ email: guard.email });
    expect(res.status).toBe(400);
  });

  test('/me sin token responde 401', async () => {
    const res = await request(app.getHttpServer()).get('/me');
    expect(res.status).toBe(401);
  });

  test('/me con token devuelve el usuario y sus roles, sin el hash de la contraseña', async () => {
    const token = await login(app, guard);
    const res = await request(app.getHttpServer()).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: guard.id,
      email: guard.email,
      fullName: 'Usuario de Prueba',
      assignments: [{ role: 'guard', scope: 'community', organizationId: null, communityId: barrio }],
      secondFactor: { required: false, enabled: false, enabledAt: null, recoveryCodesLeft: 0 },
    });
  });

  test('un token firmado con otro secreto responde 401', async () => {
    const forged = jwt.sign({ sub: guard.id }, 'otro-secreto', { expiresIn: '1h' });
    const res = await request(app.getHttpServer()).get('/me').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  test('un token vencido responde 401', async () => {
    const expired = jwt.sign({ sub: guard.id }, TEST_JWT_SECRET, { expiresIn: '-1s' });
    const res = await request(app.getHttpServer()).get('/me').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  test('el token de un usuario desactivado después de ingresar deja de servir', async () => {
    const user = await createUser(db, { role: 'guard', communityId: barrio });
    const token = await login(app, user);
    await db.query('update users set is_active = false where id = $1', [user.id]);
    const res = await request(app.getHttpServer()).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  test('/health responde sin token y dice si la base contesta', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', database: 'ok' });
  });

  test('/health responde 503 si la base no contesta, así un monitor externo se entera', async () => {
    const spy = jest.spyOn(app.get(Database), 'query').mockRejectedValueOnce(new Error('sin conexión'));
    try {
      const res = await request(app.getHttpServer()).get('/health');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'error', database: 'error' });
    } finally {
      spy.mockRestore();
    }
  });
});
