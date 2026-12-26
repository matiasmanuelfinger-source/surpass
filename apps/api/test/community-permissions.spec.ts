import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Permisos ajustables por barrio: la administración le saca a un rol de su personal o de su
 * guardia una acción de fábrica, o le da una de su mismo grupo. Rige en ese barrio solo y desde
 * el próximo pedido. Lo que administra el barrio no se ajusta.
 */
describe('permisos del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const path = (barrio = barrioA) => `/communities/${barrio}/permissions`;
  const save = (roles: Record<string, unknown>, who = 'adminA', barrio = barrioA) =>
    api().put(path(barrio)).set(as(who)).send({ roles });
  const actionsOf = async (who: string, barrio = barrioA) =>
    ((await api().get('/communities').set(as(who)).expect(200)).body as { id: string; actions: string[] }[]).find(
      (c) => c.id === barrio,
    )!.actions;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la administración ve qué se puede ajustar de cada rol, con lo de fábrica', async () => {
    const res = await api().get(path()).set(as('adminA')).expect(200);
    const guard = res.body.roles.find((r: { role: string }) => r.role === 'guard');
    expect(guard.actions).toContainEqual({ action: 'parcels.receive', factory: true, allowed: true });
    expect(guard.actions).toContainEqual({ action: 'blocklist.manage', factory: false, allowed: false });
    expect(res.body.roles.map((r: { role: string }) => r.role)).toEqual([
      'community_staff',
      'maintenance',
      'security_chief',
      'shift_supervisor',
      'guard',
      'patrol_guard',
    ]);
  });

  test('el personal y la guardia no los ven ni los cambian', async () => {
    await api().get(path()).set(as('staffA')).expect(403);
    await api().get(path()).set(as('guardA')).expect(403);
    await save({ guard: { granted: ['blocklist.manage'], revoked: [] } }, 'guardA').expect(403);
  });

  test('sacarle y darle acciones a la guardia rige enseguida, solo en ese barrio, y queda en la auditoría', async () => {
    const res = await save({ guard: { granted: ['blocklist.manage'], revoked: ['parcels.receive'] } }).expect(200);
    const guard = res.body.roles.find((r: { role: string }) => r.role === 'guard');
    expect(guard.actions).toContainEqual({ action: 'parcels.receive', factory: true, allowed: false });
    expect(guard.actions).toContainEqual({ action: 'blocklist.manage', factory: false, allowed: true });

    const actions = await actionsOf('guardA');
    expect(actions).toContain('blocklist.manage');
    expect(actions).not.toContain('parcels.receive');
    expect(await actionsOf('guardB', barrioB)).toContain('parcels.receive');
    await api()
      .post(`/communities/${barrioA}/blocks`)
      .set(as('guardA'))
      .send({ fullName: 'Pedro Prohibido', documentNumber: '20999888', reason: 'Lo pidió la administración' })
      .expect(201);

    const audit = await db.withCommunity(barrioA, async (tx) =>
      (
        await tx.query(
          "select detail from audit_log where community_id = $1 and action = 'community.permissions_update' order by id desc limit 1",
          [barrioA],
        )
      ).rows,
    );
    expect(audit[0].detail).toEqual({ role: 'guard', granted: ['blocklist.manage'], revoked: ['parcels.receive'] });
  });

  test('lo que administra el barrio, o una acción de otro grupo, no se ajusta', async () => {
    const bad = await save({ guard: { granted: ['community.configure'], revoked: [] } }).expect(400);
    expect(bad.body.message).toBe('Esa acción no se puede ajustar para ese rol.');
    await save({ guard: { granted: ['fees.manage'], revoked: [] } }).expect(400);
    await save({ community_admin: { granted: [], revoked: ['registry.manage'] } }).expect(400);
    await save({ owner: { granted: [], revoked: ['invitations.create'] } }).expect(400);
  });

  test('a quien le sacan «Atender pedidos» deja de figurar para asignarle pedidos; a quien se la dan, figura', async () => {
    const assignees = async () =>
      ((await api().get(`/communities/${barrioA}/requests/assignees`).set(as('adminA')).expect(200)).body as { id: string }[]).map(
        (p) => p.id,
      );
    expect(await assignees()).toContain(users.staffA.id);
    await save({ community_staff: { granted: [], revoked: ['requests.manage'] } }).expect(200);
    expect(await assignees()).not.toContain(users.staffA.id);
    await save({}).expect(200);
    expect(await assignees()).toContain(users.staffA.id);
  });

  test('sin ajustes vuelve a lo de fábrica', async () => {
    await save({}).expect(200);
    const actions = await actionsOf('guardA');
    expect(actions).toContain('parcels.receive');
    expect(actions).not.toContain('blocklist.manage');
  });
});
