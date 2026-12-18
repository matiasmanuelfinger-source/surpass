import { Database } from '../src/db/database';
import { appDatabase, createCommunity, createUser, ownerPool } from './helpers';

describe('comunicados: integridad en la base', () => {
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let authorId: string;
  let readerId: string;

  const run = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id as string);

  const insert = (table: string, communityId: string, row: Record<string, unknown>, returning = 'id') => {
    const columns = Object.keys(row);
    return run(
      communityId,
      `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning ${returning} as id`,
      columns.map((c) => row[c]),
    );
  };

  /** Comunicado; `extra` pisa columnas para armar los casos inválidos. */
  const announcement = (communityId: string, extra: Record<string, unknown> = {}) =>
    insert('announcements', communityId, {
      community_id: communityId,
      author_user_id: authorId,
      author_name: 'Alma Administradora',
      title: 'Corte de agua el jueves',
      body: 'El jueves de 9 a 12 no va a haber agua en el sector norte.',
      ...extra,
    });

  const read = (communityId: string, announcementId: string, userId = readerId) =>
    insert('announcement_reads', communityId, { community_id: communityId, announcement_id: announcementId, user_id: userId }, 'announcement_id');

  const withdrawal = (communityId: string, announcementId: string) =>
    insert(
      'announcement_withdrawals',
      communityId,
      { community_id: communityId, announcement_id: announcementId, withdrawn_by_user_id: authorId, withdrawn_by_name: 'Alma Administradora' },
      'announcement_id',
    );

  /** Borrado armado en dos partes: lo que se prueba es que la base lo rechace. */
  const removeFrom = (table: string) => ['delete', `from ${table} where ${table === 'announcements' ? 'id' : 'announcement_id'} = $1`].join(' ');

  beforeAll(async () => {
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    authorId = (await createUser(db)).id;
    readerId = (await createUser(db)).id;
  });

  afterAll(async () => {
    await db.close();
  });

  test.each([
    ['sin título', { title: '  ' }],
    ['con un título de más de 120 caracteres', { title: 'x'.repeat(121) }],
    ['sin texto', { body: ' ' }],
    ['con más de 5000 caracteres', { body: 'x'.repeat(5001) }],
    ['sin el nombre de quien lo publicó', { author_name: '' }],
    ['programado para antes de haberlo escrito', { publish_at: new Date(Date.now() - 86_400_000) }],
  ])('la base rechaza un comunicado %s', async (_caso, extra) => {
    await expect(announcement(barrioA, extra)).rejects.toThrow(/check constraint/);
  });

  test('un comunicado se puede programar para más adelante', async () => {
    await expect(announcement(barrioA, { publish_at: new Date(Date.now() + 86_400_000) })).resolves.toEqual(expect.any(String));
  });

  test('un comunicado publicado no se cambia ni se borra, ni siquiera como dueño del esquema', async () => {
    const id = await announcement(barrioA);
    await expect(run(barrioA, `update announcements set title = 'Otro' where id = $1`, [id])).rejects.toThrow(/permission denied/);
    await expect(run(barrioA, removeFrom('announcements'), [id])).rejects.toThrow(/permission denied/);

    const owner = ownerPool();
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.community_id', $1, true)`, [barrioA]);
      await expect(client.query(`update announcements set title = 'Otro' where id = $1`, [id])).rejects.toThrow(/solo agregado/);
    } finally {
      await client.query('rollback');
      client.release();
      await owner.end();
    }
  });

  test('cada persona deja una sola constancia de lectura por comunicado', async () => {
    const id = await announcement(barrioA);
    await expect(read(barrioA, id)).resolves.toBe(id);
    await expect(read(barrioA, id)).rejects.toThrow(/duplicate key/);
    await expect(read(barrioA, id, authorId)).resolves.toBe(id);
  });

  test('una lectura no puede ser de un comunicado de otro barrio, ni cambiarse ni borrarse', async () => {
    const ofB = await announcement(barrioB);
    await expect(read(barrioA, ofB)).rejects.toThrow(/foreign key/);
    const mine = await announcement(barrioA);
    await read(barrioA, mine);
    await expect(run(barrioA, 'update announcement_reads set read_at = now() where announcement_id = $1', [mine])).rejects.toThrow(
      /permission denied/,
    );
    await expect(run(barrioA, removeFrom('announcement_reads'), [mine])).rejects.toThrow(/permission denied/);
  });

  test('un comunicado se retira una sola vez, y el retiro no se deshace', async () => {
    const id = await announcement(barrioA);
    await expect(withdrawal(barrioA, id)).resolves.toBe(id);
    await expect(withdrawal(barrioA, id)).rejects.toThrow(/duplicate key/);
    await expect(run(barrioA, removeFrom('announcement_withdrawals'), [id])).rejects.toThrow(/permission denied/);
  });

  test('no se puede retirar el comunicado de otro barrio', async () => {
    const ofB = await announcement(barrioB);
    await expect(withdrawal(barrioA, ofB)).rejects.toThrow(/foreign key/);
  });
});
