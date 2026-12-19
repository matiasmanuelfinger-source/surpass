import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Datos del barrio: nombre, tipo, dirección y teléfono de la guardia. Los cambia quien configura
 * el barrio, en Ajustes del barrio; antes solo se cambiaban en la base. La dirección y el teléfono
 * de la guardia los ve el invitado en su página.
 */
describe('datos del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const path = (barrio = barrioA) => `/communities/${barrio}/profile`;
  const save = (body: Record<string, unknown>, who = 'adminA', barrio = barrioA) =>
    api().put(path(barrio)).set(as(who)).send(body);
  const VALID = { name: 'Los Ceibos', kind: 'country', address: 'Ruta 8 km 52, Pilar', guardPhone: '+54 11 4444-5555' };
  const auditOf = () =>
    db.withCommunity(barrioA, async (tx) =>
      (
        await tx.query<{ detail: Record<string, unknown> }>(
          "select detail from audit_log where community_id = $1 and action = 'community.profile_update' order by id",
          [barrioA],
        )
      ).rows,
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Datos' });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('de entrada tiene el nombre con que se dio de alta y nada más', async () => {
    const res = await api().get(path()).set(as('adminA')).expect(200);
    expect(res.body).toEqual({ name: 'Barrio de los Datos', kind: 'barrio', address: null, guardPhone: null });
  });

  test('la administración cambia los datos; se audita lo que cambió', async () => {
    const res = await save(VALID);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(VALID);
    expect((await api().get(path()).set(as('adminA'))).body).toEqual(VALID);
    expect((await auditOf()).at(-1)?.detail).toEqual({
      changed: {
        name: { from: 'Barrio de los Datos', to: 'Los Ceibos' },
        kind: { from: 'barrio', to: 'country' },
        address: { from: null, to: 'Ruta 8 km 52, Pilar' },
        guardPhone: { from: null, to: '+54 11 4444-5555' },
      },
    });
    const list = await api().get('/communities').set(as('guardA')).expect(200);
    expect(list.body.find((c: { id: string }) => c.id === barrioA).name).toBe('Los Ceibos');
  });

  test('guardar lo mismo no deja otra entrada; vaciar la dirección la borra', async () => {
    const before = (await auditOf()).length;
    await save(VALID).expect(200);
    expect(await auditOf()).toHaveLength(before);
    expect((await save({ ...VALID, address: '  ' })).body.address).toBeNull();
    await save(VALID).expect(200);
  });

  test.each([
    ['sin nombre', { name: ' ' }],
    ['un nombre larguísimo', { name: 'x'.repeat(121) }],
    ['un tipo que no existe', { kind: 'ciudad' }],
    ['un teléfono con letras', { guardPhone: 'llamar a Juan' }],
    ['un dato que no existe', { color: '#000000' }],
  ])('rechaza %s', async (_name, change) => {
    expect((await save({ ...VALID, ...change })).status).toBe(400);
  });

  test.each(['staffA', 'guardA', 'adminB'])('%s no ve ni cambia los datos del barrio A', async (who) => {
    expect((await api().get(path()).set(as(who))).status).toBe(403);
    expect((await save(VALID, who)).status).toBe(403);
  });

  test('soporte también los cambia', async () => {
    expect((await save(VALID, 'support')).status).toBe(200);
  });
});
