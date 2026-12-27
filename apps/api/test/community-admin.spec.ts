import { createHash } from 'crypto';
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

describe('administración de un barrio', () => {
  let app: INestApplication;
  let db: Database;
  let orgX: string;
  let barrioA: string; // de orgX
  let barrioB: string; // independiente
  const tokens: Record<string, string> = {};
  const users: Record<string, TestUser> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const newMember = (role: string) => ({
    email: `${unique('nuevo')}@example.com`,
    fullName: 'Persona Nueva',
    role,
  });
  /** Da de alta a alguien en un barrio y devuelve su usuario. */
  const addMember = async (role: string, who = 'adminA', barrio = barrioA) => {
    const body = newMember(role);
    const res = await api().post(`/communities/${barrio}/members`).set(as(who)).send(body).expect(201);
    return { userId: res.body.userId as string, email: body.email };
  };
  const activationLink = (userId: string, who = 'adminA', barrio = barrioA) =>
    api().post(`/communities/${barrio}/members/${userId}/activation-link`).set(as(who)).send();
  const auditOf = (barrio: string, action: string, entityId: string) =>
    db.withCommunity(barrio, async (tx) => {
      const { rows } = await tx.query<{ action: string; detail: Record<string, unknown> }>(
        'select action, detail from audit_log where action = $1 and entity_id = $2',
        [action, entityId],
      );
      return rows;
    });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    orgX = await createOrganization(db);
    barrioA = await createCommunity(db, { organizationId: orgX });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      superAdmin: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('qué puede hacer cada uno en sus barrios', () => {
    const actionsIn = async (who: string, barrio: string): Promise<string[] | undefined> => {
      const res = await api().get('/communities').set(as(who)).expect(200);
      return res.body.find((c: { id: string }) => c.id === barrio)?.actions;
    };

    test('el guardia ve las acciones de la guardia en su barrio', async () => {
      expect(await actionsIn('guardA', barrioA)).toEqual([
        'movements.register',
        'movements.view_shift',
        'emergencies.respond',
        'documents.view',
        'logbook.write',
        'parcels.receive',
        'patrols.walk',
        'infractions.report',
      ]);
    });

    test('el administrador ve que puede configurar, cargar el padrón y gestionar usuarios', async () => {
      expect(await actionsIn('adminA', barrioA)).toEqual(
        expect.arrayContaining(['community.configure', 'registry.manage', 'users.manage', 'users.manage_guards']),
      );
    });

    test('el jefe de seguridad gestiona guardias pero no el resto de los usuarios', async () => {
      const actions = await actionsIn('chiefA', barrioA);
      expect(actions).toContain('users.manage_guards');
      expect(actions).not.toContain('users.manage');
      expect(actions).not.toContain('registry.manage');
    });

    test('la gestión de la plataforma no figura como acción de un barrio', async () => {
      expect(await actionsIn('superAdmin', barrioA)).not.toContain('platform.manage');
    });
  });

  describe('puestos de guardia', () => {
    let gateA: string;
    let gateB: string;
    beforeAll(async () => {
      gateA = await createGate(db, barrioA, unique('Acceso'));
      gateB = await createGate(db, barrioB, unique('Acceso'));
    });

    test('el administrador crea un puesto en un acceso y lo ve en la lista', async () => {
      const name = unique('Garita');
      const created = await api().post(`/communities/${barrioA}/gates/${gateA}/posts`).set(as('adminA')).send({ name });
      expect(created.status).toBe(201);
      expect(created.body).toEqual({ id: expect.any(String), name, gateId: gateA, active: true });
      const list = await api().get(`/communities/${barrioA}/guard-posts`).set(as('adminA'));
      expect(list.status).toBe(200);
      expect(list.body).toContainEqual(created.body);
    });

    test('un nombre de puesto repetido en el mismo acceso responde 409', async () => {
      const name = unique('Repetido');
      await api().post(`/communities/${barrioA}/gates/${gateA}/posts`).set(as('adminA')).send({ name }).expect(201);
      const again = await api().post(`/communities/${barrioA}/gates/${gateA}/posts`).set(as('adminA')).send({ name });
      expect(again.status).toBe(409);
    });

    test('no se puede crear un puesto en un acceso de otro barrio', async () => {
      const res = await api()
        .post(`/communities/${barrioA}/gates/${gateB}/posts`)
        .set(as('adminA'))
        .send({ name: unique('Ajeno') });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El acceso no existe en este barrio');
    });

    test('un guardia no puede crear puestos', async () => {
      const res = await api()
        .post(`/communities/${barrioA}/gates/${gateA}/posts`)
        .set(as('guardA'))
        .send({ name: unique('No') });
      expect(res.status).toBe(403);
    });

    test('la lista de puestos de un barrio no incluye los de otro', async () => {
      const name = unique('DeB');
      await api().post(`/communities/${barrioB}/gates/${gateB}/posts`).set(as('adminB')).send({ name }).expect(201);
      const list = await api().get(`/communities/${barrioA}/guard-posts`).set(as('adminA'));
      expect(list.body.map((p: { name: string }) => p.name)).not.toContain(name);
    });

    test('crear un puesto deja una entrada de auditoría', async () => {
      const name = unique('Auditado');
      const created = await api().post(`/communities/${barrioA}/gates/${gateA}/posts`).set(as('adminA')).send({ name });
      expect(await auditOf(barrioA, 'guard_post.create', created.body.id)).toEqual([
        { action: 'guard_post.create', detail: { name, gateId: gateA } },
      ]);
    });
  });

  describe('baja de un rol', () => {
    const removeRole = (userId: string, role: string, who = 'adminA', barrio = barrioA) =>
      api().delete(`/communities/${barrio}/members/${userId}/roles/${role}`).set(as(who));

    test('el administrador quita un rol y la persona deja de figurar', async () => {
      const member = await addMember('community_staff');
      const res = await removeRole(member.userId, 'community_staff');
      expect(res.status).toBe(204);
      const list = await api().get(`/communities/${barrioA}/members`).set(as('adminA'));
      expect(list.body.map((m: { userId: string }) => m.userId)).not.toContain(member.userId);
    });

    test('la baja tiene efecto inmediato sobre una sesión ya abierta', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrioA });
      const token = await login(app, guard);
      const before = await api().get('/communities').set({ Authorization: `Bearer ${token}` });
      expect(before.body.map((c: { id: string }) => c.id)).toEqual([barrioA]);
      await removeRole(guard.id, 'guard').expect(204);
      const after = await api().get('/communities').set({ Authorization: `Bearer ${token}` });
      expect(after.body).toEqual([]);
    });

    test('el jefe de seguridad da de baja a un guardia', async () => {
      const member = await addMember('guard');
      expect((await removeRole(member.userId, 'guard', 'chiefA')).status).toBe(204);
    });

    test('el jefe de seguridad no puede quitar roles de administración', async () => {
      const member = await addMember('community_staff');
      expect((await removeRole(member.userId, 'community_staff', 'chiefA')).status).toBe(403);
    });

    test('un propietario no puede dar de baja a nadie', async () => {
      const member = await addMember('guard');
      expect((await removeRole(member.userId, 'guard', 'ownerA')).status).toBe(403);
    });

    test('el administrador de un barrio no puede quitar roles en otro', async () => {
      const member = await addMember('guard', 'adminB', barrioB);
      expect((await removeRole(member.userId, 'guard', 'adminA', barrioB)).status).toBe(403);
    });

    test('quitar un rol que la persona no tiene responde 404', async () => {
      const member = await addMember('guard');
      const res = await removeRole(member.userId, 'owner');
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Esa persona no tiene ese rol en este barrio');
    });

    test('un rol que no existe responde 400', async () => {
      const member = await addMember('guard');
      expect((await removeRole(member.userId, 'rey')).status).toBe(400);
    });

    test('nadie puede quitarse su propio rol', async () => {
      expect((await removeRole(users.adminA.id, 'community_admin')).status).toBe(409);
    });

    test('la baja deja una entrada de auditoría', async () => {
      const member = await addMember('guard');
      await removeRole(member.userId, 'guard').expect(204);
      expect(await auditOf(barrioA, 'member.remove', member.userId)).toEqual([
        { action: 'member.remove', detail: { role: 'guard' } },
      ]);
    });
  });

  describe('activación de la cuenta', () => {
    const PASSWORD = 'una-clave-larga';
    const activate = (token: string, password = PASSWORD) => api().post('/auth/activate').send({ token, password });
    const tryLogin = (email: string, password = PASSWORD) => api().post('/auth/login').send({ email, password });

    test('la lista de usuarios indica quién todavía no activó su cuenta', async () => {
      const member = await addMember('guard');
      const list = await api().get(`/communities/${barrioA}/members`).set(as('adminA'));
      expect(list.body.find((m: { userId: string }) => m.userId === member.userId).activated).toBe(false);
      expect(list.body.find((m: { userId: string }) => m.userId === users.guardA.id).activated).toBe(true);
    });

    test('con el enlace de activación la persona fija su contraseña y puede ingresar', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      expect(link.status).toBe(201);
      expect(link.body).toEqual({ token: expect.any(String), expiresAt: expect.any(String), emailedTo: null });
      const hours = (new Date(link.body.expiresAt).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(71);
      expect(hours).toBeLessThanOrEqual(72);

      expect((await tryLogin(member.email)).status).toBe(401);
      const activated = await activate(link.body.token);
      expect(activated.status).toBe(200);
      expect(activated.body).toEqual({ email: member.email });
      expect((await tryLogin(member.email)).status).toBe(200);
    });

    test('el enlace sirve una sola vez', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      await activate(link.body.token).expect(200);
      const again = await activate(link.body.token, 'otra-clave-distinta');
      expect(again.status).toBe(400);
      expect((await tryLogin(member.email, 'otra-clave-distinta')).status).toBe(401);
    });

    test('pedir un enlace nuevo anula el anterior', async () => {
      const member = await addMember('guard');
      const first = await activationLink(member.userId);
      const second = await activationLink(member.userId);
      expect((await activate(first.body.token)).status).toBe(400);
      expect((await activate(second.body.token)).status).toBe(200);
    });

    test('un enlace vencido no sirve', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      await db.query("update account_activations set expires_at = now() - interval '1 minute' where user_id = $1", [
        member.userId,
      ]);
      const res = await activate(link.body.token);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('El enlace no es válido o ya venció. Pedí uno nuevo a la administración.');
    });

    test('un enlace inventado no sirve', async () => {
      expect((await activate('no-existe')).status).toBe(400);
    });

    test('una contraseña de menos de 10 caracteres responde 400 y no gasta el enlace', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      expect((await activate(link.body.token, 'corta')).status).toBe(400);
      expect((await activate(link.body.token)).status).toBe(200);
    });

    test('la base guarda solo la huella del enlace, no el enlace', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      const { rows } = await db.query<{ token_hash: string }>(
        'select token_hash from account_activations where user_id = $1',
        [member.userId],
      );
      expect(rows).toEqual([{ token_hash: createHash('sha256').update(link.body.token).digest('hex') }]);
    });

    test('no se genera enlace para una cuenta que ya tiene contraseña', async () => {
      const res = await activationLink(users.guardA.id);
      expect(res.status).toBe(409);
    });

    test('el administrador de un barrio no genera enlaces para quien tiene roles en otro barrio', async () => {
      const body = newMember('owner');
      const inA = await api().post(`/communities/${barrioA}/members`).set(as('adminA')).send(body).expect(201);
      await api().post(`/communities/${barrioB}/members`).set(as('adminB')).send(body).expect(201);
      expect((await activationLink(inA.body.userId)).status).toBe(409);
      expect((await activationLink(inA.body.userId, 'superAdmin')).status).toBe(201);
    });

    test('el jefe de seguridad genera enlaces para guardias y no para otros roles', async () => {
      const guard = await addMember('guard');
      const staff = await addMember('community_staff');
      expect((await activationLink(guard.userId, 'chiefA')).status).toBe(201);
      expect((await activationLink(staff.userId, 'chiefA')).status).toBe(403);
    });

    test('un propietario no puede generar enlaces', async () => {
      const member = await addMember('guard');
      expect((await activationLink(member.userId, 'ownerA')).status).toBe(403);
    });

    test('no se genera enlace para quien no es usuario del barrio', async () => {
      const inB = await addMember('guard', 'adminB', barrioB);
      expect((await activationLink(inB.userId)).status).toBe(404);
      expect((await activationLink(inB.userId, 'adminA', barrioB)).status).toBe(403);
    });

    test('generar el enlace y activar la cuenta quedan en la auditoría', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      expect(await auditOf(barrioA, 'member.activation_link', member.userId)).toHaveLength(1);
      await activate(link.body.token).expect(200);
      const { rows } = await db.query<{ actor_user_id: string }>(
        "select actor_user_id from audit_log where action = 'account.activate' and entity_id = $1",
        [member.userId],
      );
      expect(rows).toEqual([{ actor_user_id: member.userId }]);
    });

    test('el enlace nunca pisa una contraseña que la cuenta ya tiene', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      await db.query("update users set password_hash = 'scrypt$ya$tiene$clave' where id = $1", [member.userId]);
      expect((await activate(link.body.token)).status).toBe(400);
      const { rows } = await db.query<{ password_hash: string }>('select password_hash from users where id = $1', [
        member.userId,
      ]);
      expect(rows[0].password_hash).toBe('scrypt$ya$tiene$clave');
    });

    test('una cuenta desactivada no se puede activar', async () => {
      const member = await addMember('guard');
      const link = await activationLink(member.userId);
      await db.query('update users set is_active = false where id = $1', [member.userId]);
      expect((await activate(link.body.token)).status).toBe(400);
    });
  });
});
