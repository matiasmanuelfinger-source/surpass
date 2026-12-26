import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { RetentionSweep } from '../src/platform/retention';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/**
 * Cuánto se guardan las fotos del puesto: cada barrio elige los días (`movementPhotoDays`, de 30 a
 * 3650; de fábrica 3650). Pasado ese plazo, una barrida las borra y lo deja en la auditoría. La base
 * no deja borrar una foto que todavía está dentro del plazo de su barrio: el movimiento sigue siendo
 * de solo agregado y la foto solo se va cuando venció.
 */
describe('cuánto se guardan las fotos del puesto', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  /** Un ingreso con su foto, sacada hace `daysAgo` días. */
  const photoFrom = async (barrio: string, daysAgo: number) => {
    const [lot] = await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, unique('F')]);
    const gate = await createGate(db, barrio, unique('Acceso'));
    const [post] = await sql(barrio, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrio,
      gate,
      unique('Puesto'),
    ]);
    const guard = await createUser(db, { role: 'guard', communityId: barrio });
    const [shift] = await sql(barrio, 'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id', [
      barrio,
      post.id,
      guard.id,
    ]);
    const [movement] = await sql(
      barrio,
      `with fresh as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                              category, full_name, lot_id, basis)
       select id, id, $1, 'entry', $2, $3, $4, 'manual', 'visit', 'Visita Foto', $5, 'registry' from fresh
       returning id`,
      [barrio, shift.id, post.id, guard.id, lot.id],
    );
    await sql(
      barrio,
      `insert into movement_photos (movement_id, community_id, content, created_at)
       values ($1, $2, $3, now() - make_interval(days => $4))`,
      [movement.id, barrio, JPEG, daysAgo],
    );
    return movement.id;
  };
  const hasPhoto = async (barrio: string, movementId: string) =>
    (await sql(barrio, 'select 1 from movement_photos where movement_id = $1', [movementId])).length === 1;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    users.adminA = await createUser(db, { role: 'community_admin', communityId: barrioA });
    tokens.adminA = await login(app, users.adminA);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la administración elige cuántos días se guardan las fotos del puesto', async () => {
    const read = await request(app.getHttpServer())
      .get(`/communities/${barrioA}/access-rules`)
      .set('Authorization', `Bearer ${tokens.adminA}`)
      .expect(200);
    expect(read.body.rules.movementPhotoDays).toBe(3650);
    expect(read.body.limits.movementPhotoDays).toEqual({ min: 30, max: 3650 });
    const res = await request(app.getHttpServer())
      .put(`/communities/${barrioA}/access-rules`)
      .set('Authorization', `Bearer ${tokens.adminA}`)
      .send({ ...read.body.rules, movementPhotoDays: 90 });
    expect(res.status).toBe(200);
    expect(res.body.rules.movementPhotoDays).toBe(90);
  });

  test('la base no deja borrar una foto que está dentro del plazo de su barrio', async () => {
    const recent = await photoFrom(barrioA, 10);
    await expect(sql(barrioA, 'delete from movement_photos where movement_id = $1', [recent])).rejects.toThrow();
    expect(await hasPhoto(barrioA, recent)).toBe(true);
  });

  test('la barrida borra solo las vencidas de cada barrio y lo deja en la auditoría', async () => {
    const old = await photoFrom(barrioA, 120);
    const recent = await photoFrom(barrioA, 60);
    // En el barrio B rige lo de fábrica (10 años): una foto de 400 días queda.
    const keptB = await photoFrom(barrioB, 400);
    await app.get(RetentionSweep).sweep();
    expect(await hasPhoto(barrioA, old)).toBe(false);
    expect(await hasPhoto(barrioA, recent)).toBe(true);
    expect(await hasPhoto(barrioB, keptB)).toBe(true);
    // El movimiento sigue, sin foto.
    expect(await sql(barrioA, 'select id from movements where id = $1', [old])).toHaveLength(1);
    const audits = await sql<{ detail: Record<string, unknown>; actor_user_id: string | null }>(
      barrioA,
      `select detail, actor_user_id from audit_log where action = 'retention.purge' and community_id = $1`,
      [barrioA],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_user_id: null, detail: { photos: 1, days: 90 } });
    // Sin nada vencido, la barrida no anota nada.
    await app.get(RetentionSweep).sweep();
    expect(
      await sql(barrioA, `select id from audit_log where action = 'retention.purge' and community_id = $1`, [barrioA]),
    ).toHaveLength(1);
  });
});
