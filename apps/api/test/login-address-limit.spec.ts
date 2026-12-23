import { INestApplication } from '@nestjs/common';
import { randomInt } from 'crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { Database } from '../src/db/database';
import { appDatabase, createCommunity, createTestApp, createUser, ownerPool, unique } from './helpers';

/**
 * Límite de intentos de ingreso por dirección de red. En el servidor, el proxy de adelante
 * informa la dirección de quien pide (`X-Surpass-Client-Ip`) y la API la cuenta: veinte
 * contraseñas mal desde una dirección la frenan 15 minutos, pruebe el correo que pruebe, y el
 * freno de un correo vale para la dirección que insistió. Así quien conoce un correo ya no le
 * frena el ingreso a su dueño, que entra desde otra conexión.
 */
describe('límite de intentos de ingreso por dirección de red', () => {
  let app: INestApplication;
  let plain: INestApplication;
  let db: Database;
  let owner: Pool;
  let barrio: string;

  const BLOCKED = 'Demasiados intentos fallidos. Esperá 15 minutos y probá de nuevo.';
  const ADDRESS_BLOCKED = 'Demasiados intentos fallidos desde esta conexión. Esperá 15 minutos y probá de nuevo.';
  // Direcciones de documentación (RFC 5737 y 3849), distintas en cada prueba: otras suites corren a la vez.
  const newAddress = () => `198.51.${randomInt(0, 256)}.${randomInt(1, 255)}`;
  const newAddressV6 = () => `2001:db8:${randomInt(0, 65536).toString(16)}:${randomInt(0, 65536).toString(16)}::1`;
  const attempt = (email: string, password: string, address?: string, target: INestApplication = app) => {
    const req = request(target.getHttpServer()).post('/auth/login');
    if (address !== undefined) req.set('X-Surpass-Client-Ip', address);
    return req.send({ email, password });
  };
  const fail = async (email: string, times: number, address?: string) => {
    for (let i = 0; i < times; i++) expect((await attempt(email, 'clave-equivocada', address)).status).toBe(401);
  };
  const newGuard = () => createUser(db, { role: 'guard', communityId: barrio });
  const someEmail = () => `${unique('nadie')}@example.com`;

  beforeAll(async () => {
    app = await createTestApp({ trustClientIp: true });
    plain = await createTestApp();
    db = appDatabase();
    owner = ownerPool();
    barrio = await createCommunity(db);
  });

  afterAll(async () => {
    await app.close();
    await plain.close();
    await db.close();
    await owner.end();
  });

  test('cinco intentos fallidos desde una dirección no le frenan el ingreso al dueño, que entra desde otra', async () => {
    const guard = await newGuard();
    const attacker = newAddress();
    await fail(guard.email, 5, attacker);
    const again = await attempt(guard.email, guard.password, attacker);
    expect(again.status).toBe(429);
    expect(again.body.message).toBe(BLOCKED);
    expect((await attempt(guard.email, guard.password, newAddress())).status).toBe(200);
  });

  test('veinte intentos fallidos desde una dirección la frenan para cualquier correo', async () => {
    const guard = await newGuard();
    const attacker = newAddress();
    for (let i = 0; i < 5; i++) await fail(someEmail(), 4, attacker);
    const blocked = await attempt(guard.email, guard.password, attacker);
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toBe(ADDRESS_BLOCKED);
    expect((await attempt(guard.email, guard.password, newAddress())).status).toBe(200);
  });

  test('las direcciones IPv6 se cuentan por red (/64), que es lo que recibe una conexión', async () => {
    const guard = await newGuard();
    const network = newAddressV6().replace(/::1$/, '');
    for (let i = 0; i < 5; i++) await fail(someEmail(), 4, `${network}:${i}:0:0:${i + 1}`);
    const blocked = await attempt(guard.email, guard.password, `${network}::abcd`);
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toBe(ADDRESS_BLOCKED);
  });

  test('un correo que recibe cincuenta intentos fallidos desde muchas direcciones se frena para todas', async () => {
    const guard = await newGuard();
    for (let i = 0; i < 10; i++) await fail(guard.email, 5, newAddress());
    const blocked = await attempt(guard.email, guard.password, newAddress());
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toBe(BLOCKED);
  });

  test('un ingreso correcto pone en cero los intentos de ese correo, no los de la dirección', async () => {
    const guard = await newGuard();
    const address = newAddress();
    await fail(someEmail(), 4, address);
    await fail(guard.email, 4, address);
    expect((await attempt(guard.email, guard.password, address)).status).toBe(200);
    await fail(guard.email, 4, address);
    expect((await attempt(guard.email, guard.password, address)).status).toBe(200);
    for (let i = 0; i < 4; i++) await fail(someEmail(), 4, address);
    expect((await attempt(guard.email, guard.password, address)).body.message).toBe(ADDRESS_BLOCKED);
  });

  test('una dirección que no es válida no cuenta: rige el freno por correo de siempre', async () => {
    const guard = await newGuard();
    for (const bad of ['no-es-una-ip', '1.2.3.4, 5.6.7.8', '999.1.1.1', '']) {
      await fail(guard.email, 1, bad);
    }
    await fail(guard.email, 1, 'otra cosa');
    expect((await attempt(guard.email, guard.password, 'tampoco')).status).toBe(429);
  });

  test('sin proxy de confianza el encabezado no se mira: el freno sigue siendo por correo', async () => {
    const guard = await newGuard();
    for (let i = 0; i < 5; i++) {
      expect((await attempt(guard.email, 'clave-equivocada', newAddress(), plain)).status).toBe(401);
    }
    expect((await attempt(guard.email, guard.password, newAddress(), plain)).status).toBe(429);
  });

  test('de la dirección se guarda una huella, nunca la dirección', async () => {
    const address = newAddress();
    await fail(someEmail(), 1, address);
    const { rows } = await owner.query('select row_to_json(a)::text as row from login_attempts a');
    for (const { row } of rows) expect(row).not.toContain(address);
    const hashed = await owner.query('select count(*)::int as n from login_attempts where address_hash is not null');
    expect(hashed.rows[0].n).toBeGreaterThan(0);
  });
});
