import { Database } from '../src/db/database';
import { appDatabase, createCommunity, createGate, createUser, ownerPool } from './helpers';

describe('libro de novedades: integridad en la base', () => {
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let userId: string;
  let a: { postId: string; shiftId: string };
  let b: { postId: string; shiftId: string };

  const run = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id as string);

  const insert = (table: string, communityId: string, row: Record<string, unknown>) => {
    const columns = Object.keys(row);
    return run(
      communityId,
      `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      columns.map((c) => row[c]),
    );
  };

  /** Novedad; `extra` pisa columnas para armar los casos inválidos. */
  const entry = (communityId: string, from: typeof a, extra: Record<string, unknown> = {}) =>
    insert('logbook_entries', communityId, {
      community_id: communityId,
      shift_id: from.shiftId,
      guard_post_id: from.postId,
      author_user_id: userId,
      author_name: 'Guardia de Prueba',
      kind: 'general',
      body: 'Sin novedades en la recorrida.',
      ...extra,
    });

  const photo = (communityId: string, entryId: string, extra: Record<string, unknown> = {}) =>
    insert('logbook_photos', communityId, {
      community_id: communityId,
      entry_id: entryId,
      position: 1,
      content: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      ...extra,
    });

  const seed = async (communityId: string) => {
    const gateId = await createGate(db, communityId, 'Acceso');
    const postId = await run(communityId, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      communityId,
      gateId,
      'Puesto 1',
    ]);
    const guard = await createUser(db);
    const shiftId = await run(communityId, 'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id', [
      communityId,
      postId,
      guard.id,
    ]);
    return { postId, shiftId };
  };

  beforeAll(async () => {
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    userId = (await createUser(db)).id;
    a = await seed(barrioA);
    b = await seed(barrioB);
  });

  afterAll(async () => {
    await db.close();
  });

  test('una novedad no puede ser de un turno ni de un puesto de otro barrio', async () => {
    await expect(entry(barrioA, a)).resolves.toEqual(expect.any(String));
    await expect(entry(barrioA, { ...a, shiftId: b.shiftId })).rejects.toThrow(/foreign key/);
    await expect(entry(barrioA, { ...a, postId: b.postId })).rejects.toThrow(/foreign key/);
  });

  test.each([
    ['sin texto', { body: '   ' }],
    ['con más de 2000 caracteres', { body: 'x'.repeat(2001) }],
    ['de un tipo que no existe', { kind: 'chisme' }],
    ['sin el nombre de quien la escribió', { author_name: ' ' }],
  ])('la base rechaza una novedad %s', async (_caso, extra) => {
    await expect(entry(barrioA, a, extra)).rejects.toThrow(/check constraint/);
  });

  test('una novedad escrita no se cambia ni se borra, ni siquiera como dueño del esquema', async () => {
    const id = await entry(barrioA, a);
    await expect(run(barrioA, `update logbook_entries set body = 'Otra cosa' where id = $1`, [id])).rejects.toThrow(/permission denied/);
    const remove = ['delete', 'from logbook_entries where id = $1'].join(' ');
    await expect(run(barrioA, remove, [id])).rejects.toThrow(/permission denied/);

    const owner = ownerPool();
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.community_id', $1, true)`, [barrioA]);
      await expect(client.query(`update logbook_entries set body = 'Otra cosa' where id = $1`, [id])).rejects.toThrow(/solo agregado/);
    } finally {
      await client.query('rollback');
      client.release();
      await owner.end();
    }
  });

  test('una novedad lleva hasta 3 fotos, cada una en su lugar', async () => {
    const id = await entry(barrioA, a);
    await expect(photo(barrioA, id, { position: 1 })).resolves.toEqual(expect.any(String));
    await expect(photo(barrioA, id, { position: 3 })).resolves.toEqual(expect.any(String));
    await expect(photo(barrioA, id, { position: 1 })).rejects.toThrow(/duplicate key/);
    await expect(photo(barrioA, id, { position: 4 })).rejects.toThrow(/check constraint/);
    await expect(photo(barrioA, id, { position: 0 })).rejects.toThrow(/check constraint/);
  });

  test.each([
    ['vacía', Buffer.alloc(0)],
    ['de más de 400 KB', Buffer.alloc(400_001, 1)],
  ])('la base rechaza una foto %s', async (_caso, content) => {
    const id = await entry(barrioA, a);
    await expect(photo(barrioA, id, { content })).rejects.toThrow(/check constraint/);
  });

  test('una foto no puede colgar de una novedad de otro barrio, ni cambiarse ni borrarse', async () => {
    const ofB = await entry(barrioB, b);
    await expect(photo(barrioA, ofB)).rejects.toThrow(/foreign key/);
    const mine = await entry(barrioA, a);
    const photoId = await photo(barrioA, mine);
    await expect(run(barrioA, 'update logbook_photos set position = 2 where id = $1', [photoId])).rejects.toThrow(/permission denied/);
    const remove = ['delete', 'from logbook_photos where id = $1'].join(' ');
    await expect(run(barrioA, remove, [photoId])).rejects.toThrow(/permission denied/);
  });

  test('la constancia de traspaso de un turno no puede apuntar al turno de otro barrio', async () => {
    const mark = 'update shifts set handover_read_at = now(), handover_from_shift_id = $2 where id = $1 returning id';
    await expect(run(barrioA, mark, [a.shiftId, b.shiftId])).rejects.toThrow(/foreign key/);
  });

  test('la constancia de traspaso lleva las dos cosas o ninguna: cuándo se leyó y de qué turno', async () => {
    const guard = await createUser(db);
    const previous = await run(
      barrioA,
      `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
       values ($1, $2, $3, now() - interval '9 hours', now() - interval '1 hour') returning id`,
      [barrioA, a.postId, guard.id],
    );
    await expect(run(barrioA, 'update shifts set handover_read_at = now() where id = $1 returning id', [a.shiftId])).rejects.toThrow(
      /check constraint/,
    );
    await expect(run(barrioA, 'update shifts set handover_from_shift_id = $2 where id = $1 returning id', [a.shiftId, previous])).rejects.toThrow(
      /check constraint/,
    );
    const mark = 'update shifts set handover_read_at = now(), handover_from_shift_id = $2 where id = $1 returning id';
    await expect(run(barrioA, mark, [a.shiftId, previous])).resolves.toBe(a.shiftId);
  });
});
