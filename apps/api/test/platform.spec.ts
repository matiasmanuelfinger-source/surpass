import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createOrganization,
  createTestApp,
  createUser,
  login,
  unique,
} from './helpers';

describe('API de plataforma', () => {
  let app: INestApplication;
  let db: Database;
  let orgX: string;
  let orgY: string;
  let barrioA: string; // de orgX
  let barrioB: string; // de orgY
  let barrioC: string; // independiente
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    orgX = await createOrganization(db);
    orgY = await createOrganization(db);
    barrioA = await createCommunity(db, { organizationId: orgX });
    barrioB = await createCommunity(db, { organizationId: orgY });
    barrioC = await createCommunity(db);
    await createGate(db, barrioB, 'Acceso de B');

    const users: Record<string, TestUser> = {
      superAdmin: await createUser(db, { role: 'super_admin' }),
      orgAdminX: await createUser(db, { role: 'org_admin', organizationId: orgX }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      noRoles: await createUser(db),
    };
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('organizaciones', () => {
    test('el super admin crea una organización', async () => {
      const name = unique('Seguridad del Sur');
      const res = await api().post('/organizations').set(as('superAdmin')).send({ name });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: expect.any(String), name });
    });

    test('un administrador de barrio no puede crear organizaciones', async () => {
      const res = await api().post('/organizations').set(as('adminA')).send({ name: 'No debería' });
      expect(res.status).toBe(403);
    });

    test('un nombre vacío responde 400', async () => {
      const res = await api().post('/organizations').set(as('superAdmin')).send({ name: '   ' });
      expect(res.status).toBe(400);
    });

    test('sin token responde 401', async () => {
      const res = await api().post('/organizations').send({ name: 'Anónima' });
      expect(res.status).toBe(401);
    });
  });

  describe('barrios', () => {
    test('el super admin crea un barrio dentro de una organización', async () => {
      const name = unique('Barrio nuevo');
      const res = await api()
        .post('/communities')
        .set(as('superAdmin'))
        .send({ name, kind: 'country', organizationId: orgX });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: expect.any(String), name, kind: 'country', organizationId: orgX });
    });

    test('el super admin crea un barrio independiente', async () => {
      const res = await api().post('/communities').set(as('superAdmin')).send({ name: unique('Independiente') });
      expect(res.status).toBe(201);
      expect(res.body.organizationId).toBeNull();
      expect(res.body.kind).toBe('barrio');
    });

    test('crear un barrio en una organización inexistente responde 400', async () => {
      const res = await api()
        .post('/communities')
        .set(as('superAdmin'))
        .send({ name: 'Huérfano', organizationId: '99999999-9999-4999-8999-999999999999' });
      expect(res.status).toBe(400);
    });

    test('un admin de organización no puede crear barrios', async () => {
      const res = await api().post('/communities').set(as('orgAdminX')).send({ name: 'No debería' });
      expect(res.status).toBe(403);
    });

    test('el super admin ve todos los barrios', async () => {
      const res = await api().get('/communities').set(as('superAdmin'));
      const ids = res.body.map((c: { id: string }) => c.id);
      expect(ids).toEqual(expect.arrayContaining([barrioA, barrioB, barrioC]));
    });

    test('un admin de organización ve solo los barrios de su organización', async () => {
      const res = await api().get('/communities').set(as('orgAdminX'));
      const ids = res.body.map((c: { id: string }) => c.id);
      expect(ids).toContain(barrioA);
      expect(ids).not.toContain(barrioB);
      expect(ids).not.toContain(barrioC);
    });

    test('un guardia ve solo su barrio', async () => {
      const res = await api().get('/communities').set(as('guardA'));
      expect(res.body.map((c: { id: string }) => c.id)).toEqual([barrioA]);
    });

    test('un usuario sin roles no ve ningún barrio', async () => {
      const res = await api().get('/communities').set(as('noRoles'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });
  });

  describe('accesos de un barrio', () => {
    test('el administrador del barrio crea un acceso y luego lo ve en la lista', async () => {
      const name = unique('Portería');
      const created = await api().post(`/communities/${barrioA}/gates`).set(as('adminA')).send({ name });
      expect(created.status).toBe(201);
      expect(created.body).toEqual({ id: expect.any(String), name, active: true });

      const list = await api().get(`/communities/${barrioA}/gates`).set(as('adminA'));
      expect(list.status).toBe(200);
      expect(list.body).toContainEqual({ id: created.body.id, name, active: true });
    });

    test('la lista de un barrio no incluye accesos de otro', async () => {
      const list = await api().get(`/communities/${barrioA}/gates`).set(as('adminA'));
      expect(list.body.map((g: { name: string }) => g.name)).not.toContain('Acceso de B');
    });

    test('el administrador de un barrio no puede ver ni crear accesos en otro', async () => {
      const read = await api().get(`/communities/${barrioB}/gates`).set(as('adminA'));
      const write = await api().post(`/communities/${barrioB}/gates`).set(as('adminA')).send({ name: 'Intruso' });
      expect(read.status).toBe(403);
      expect(write.status).toBe(403);
    });

    test('el admin de la organización administra los accesos de sus barrios y no los de otra', async () => {
      const own = await api()
        .post(`/communities/${barrioA}/gates`)
        .set(as('orgAdminX'))
        .send({ name: unique('Acceso servicio') });
      const foreign = await api().get(`/communities/${barrioB}/gates`).set(as('orgAdminX'));
      expect(own.status).toBe(201);
      expect(foreign.status).toBe(403);
    });

    test('un guardia no puede crear accesos', async () => {
      const res = await api().post(`/communities/${barrioA}/gates`).set(as('guardA')).send({ name: 'No debería' });
      expect(res.status).toBe(403);
    });

    test('un nombre de acceso repetido en el mismo barrio responde 409', async () => {
      const name = unique('Duplicado');
      await api().post(`/communities/${barrioA}/gates`).set(as('adminA')).send({ name }).expect(201);
      const again = await api().post(`/communities/${barrioA}/gates`).set(as('adminA')).send({ name });
      expect(again.status).toBe(409);
    });

    test('un barrio inexistente responde 404', async () => {
      const res = await api().get('/communities/99999999-9999-4999-8999-999999999999/gates').set(as('superAdmin'));
      expect(res.status).toBe(404);
    });

    test('un identificador de barrio mal formado responde 400', async () => {
      const res = await api().get('/communities/no-es-un-uuid/gates').set(as('superAdmin'));
      expect(res.status).toBe(400);
    });

    test('crear un acceso deja una entrada de auditoría en ese barrio', async () => {
      const name = unique('Auditado');
      const created = await api().post(`/communities/${barrioA}/gates`).set(as('adminA')).send({ name });
      const entries = await db.withCommunity(barrioA, async (tx) => {
        const { rows } = await tx.query(
          "select action, entity, detail from audit_log where entity = 'gate' and entity_id = $1",
          [created.body.id],
        );
        return rows;
      });
      expect(entries).toEqual([{ action: 'gate.create', entity: 'gate', detail: { name } }]);
    });
  });

  describe('usuarios de un barrio', () => {
    const newMember = (role: string) => ({
      email: `${unique('nuevo')}@example.com`,
      fullName: 'Persona Nueva',
      role,
    });

    test('el administrador del barrio da de alta a un usuario con un rol', async () => {
      const body = newMember('community_staff');
      const res = await api().post(`/communities/${barrioA}/members`).set(as('adminA')).send(body);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ userId: expect.any(String), email: body.email, role: 'community_staff' });

      const list = await api().get(`/communities/${barrioA}/members`).set(as('adminA'));
      expect(list.body).toContainEqual({
        userId: res.body.userId,
        email: body.email,
        fullName: 'Persona Nueva',
        role: 'community_staff',
        activated: false,
        secondFactor: false,
        passwordHelpAt: null,
      });
    });

    test('dar un rol a un correo que ya existe reutiliza el usuario', async () => {
      const body = newMember('guard');
      const first = await api().post(`/communities/${barrioA}/members`).set(as('adminA')).send(body);
      const second = await api()
        .post(`/communities/${barrioA}/members`)
        .set(as('adminA'))
        .send({ ...body, email: body.email.toUpperCase(), role: 'owner' });
      expect(second.status).toBe(201);
      expect(second.body.userId).toBe(first.body.userId);
    });

    test('repetir el mismo rol para el mismo usuario responde 409', async () => {
      const body = newMember('guard');
      await api().post(`/communities/${barrioA}/members`).set(as('adminA')).send(body).expect(201);
      const again = await api().post(`/communities/${barrioA}/members`).set(as('adminA')).send(body);
      expect(again.status).toBe(409);
    });

    test('el jefe de seguridad da de alta guardias', async () => {
      const res = await api().post(`/communities/${barrioA}/members`).set(as('chiefA')).send(newMember('guard'));
      expect(res.status).toBe(201);
    });

    test('el jefe de seguridad no puede dar roles de administración', async () => {
      const res = await api()
        .post(`/communities/${barrioA}/members`)
        .set(as('chiefA'))
        .send(newMember('community_admin'));
      expect(res.status).toBe(403);
    });

    test('un propietario no puede dar de alta usuarios', async () => {
      const res = await api().post(`/communities/${barrioA}/members`).set(as('ownerA')).send(newMember('guard'));
      expect(res.status).toBe(403);
    });

    test('desde un barrio no se pueden dar roles de plataforma ni de organización', async () => {
      const superRole = await api()
        .post(`/communities/${barrioA}/members`)
        .set(as('superAdmin'))
        .send(newMember('super_admin'));
      const orgRole = await api()
        .post(`/communities/${barrioA}/members`)
        .set(as('superAdmin'))
        .send(newMember('org_admin'));
      expect(superRole.status).toBe(400);
      expect(orgRole.status).toBe(400);
    });

    test('el administrador de un barrio no puede dar de alta usuarios en otro', async () => {
      const res = await api().post(`/communities/${barrioB}/members`).set(as('adminA')).send(newMember('guard'));
      expect(res.status).toBe(403);
    });

    test('la lista de usuarios de un barrio no incluye los de otro', async () => {
      const inB = await createUser(db, { role: 'guard', communityId: barrioB });
      const list = await api().get(`/communities/${barrioA}/members`).set(as('adminA'));
      expect(list.body.map((m: { email: string }) => m.email)).not.toContain(inB.email);
    });

    test('un correo inválido responde 400', async () => {
      const res = await api()
        .post(`/communities/${barrioA}/members`)
        .set(as('adminA'))
        .send({ email: 'sin-arroba', fullName: 'X', role: 'guard' });
      expect(res.status).toBe(400);
    });
  });
});
