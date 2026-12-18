import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSuperAdmin } from '../src/cli/bootstrap';
import { Database } from '../src/db/database';
import { appDatabase, createTestApp, unique } from './helpers';

describe('alta del primer super admin', () => {
  let app: INestApplication;
  let db: Database;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('el super admin creado puede ingresar y crear organizaciones', async () => {
    const email = `${unique('admin')}@example.com`;
    await createSuperAdmin(db, { email, fullName: 'Admin Inicial', password: 'Una-clave-larga-2026' });

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'Una-clave-larga-2026' });
    expect(loginRes.status).toBe(200);

    const res = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`)
      .send({ name: unique('Org inicial') });
    expect(res.status).toBe(201);
  });

  test('rechaza una contraseña de menos de 12 caracteres', async () => {
    const attempt = createSuperAdmin(db, {
      email: `${unique('admin')}@example.com`,
      fullName: 'Admin',
      password: 'corta-123',
    });
    await expect(attempt).rejects.toThrow(/12 caracteres/);
  });

  test('rechaza un correo que ya tiene usuario, sin tocar su contraseña', async () => {
    const email = `${unique('admin')}@example.com`;
    await createSuperAdmin(db, { email, fullName: 'Admin', password: 'Una-clave-larga-2026' });
    const again = createSuperAdmin(db, { email, fullName: 'Otro', password: 'Otra-clave-larga-2026' });
    await expect(again).rejects.toThrow(/ya existe/);

    const stillOld = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'Una-clave-larga-2026' });
    expect(stillOld.status).toBe(200);
  });
});
