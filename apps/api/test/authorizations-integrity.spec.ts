import { Database } from '../src/db/database';
import { appDatabase, createCommunity, createGate, createUser } from './helpers';

describe('invitaciones y autorizaciones: integridad en la base', () => {
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let userId: string;
  let a: { lotId: string; personId: string; postId: string; shiftId: string; authorizationId: string };
  let b: { lotId: string; personId: string; authorizationId: string };

  const insertIn = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id as string);

  /** Invitación de un día; `extra` pisa columnas para armar los casos inválidos. */
  const authorize = (communityId: string, lotId: string, personId: string, extra: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      community_id: communityId,
      lot_id: lotId,
      kind: 'single',
      guest_name: 'Invitada de Prueba',
      valid_from: '2027-03-10',
      valid_until: '2027-03-10',
      max_uses: 1,
      created_by_user_id: userId,
      created_by_person_id: personId,
      created_by_name: 'Titular del Lote',
      ...extra,
    };
    const columns = Object.keys(row);
    return insertIn(
      communityId,
      `insert into authorizations (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      columns.map((c) => row[c]),
    );
  };

  const seed = async (communityId: string) => {
    const lotId = await insertIn(communityId, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      communityId,
      '10',
    ]);
    const personId = await insertIn(
      communityId,
      'insert into persons (community_id, full_name) values ($1, $2) returning id',
      [communityId, 'Titular del Lote'],
    );
    return { lotId, personId, authorizationId: await authorize(communityId, lotId, personId) };
  };

  beforeAll(async () => {
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    userId = (await createUser(db)).id;
    const seedA = await seed(barrioA);
    b = await seed(barrioB);
    const gateId = await createGate(db, barrioA, 'Acceso');
    const postId = await insertIn(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gateId, 'Puesto 1'],
    );
    const shiftId = await insertIn(
      barrioA,
      'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id',
      [barrioA, postId, userId],
    );
    a = { ...seedA, postId, shiftId };
  });

  afterAll(async () => {
    await db.close();
  });

  test('una autorización no puede ser para un lote de otro barrio ni a nombre de una persona de otro barrio', async () => {
    await expect(authorize(barrioA, b.lotId, a.personId)).rejects.toThrow(/foreign key/);
    await expect(authorize(barrioA, a.lotId, b.personId)).rejects.toThrow(/foreign key/);
  });

  test('una credencial no puede colgar de una autorización de otro barrio', async () => {
    const sql = 'insert into credentials (community_id, authorization_id) values ($1, $2) returning id';
    await expect(insertIn(barrioA, sql, [barrioA, a.authorizationId])).resolves.toEqual(expect.any(String));
    await expect(insertIn(barrioA, sql, [barrioA, b.authorizationId])).rejects.toThrow(/foreign key/);
  });

  const ENTRY_SQL = `
    with nuevo as (select gen_random_uuid() as id)
    insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id,
                           method, category, full_name, lot_id, basis, authorization_id)
    select id, id, $1, 'entry', $2, $3, $4, 'qr', 'visit', 'Invitada de Prueba', $5, $6, $7 from nuevo
    returning id`;

  test('un ingreso con invitación apunta a una autorización del mismo barrio', async () => {
    const params = [barrioA, a.shiftId, a.postId, userId, a.lotId, 'authorization'];
    await expect(insertIn(barrioA, ENTRY_SQL, [...params, a.authorizationId])).resolves.toEqual(expect.any(String));
    await expect(insertIn(barrioA, ENTRY_SQL, [...params, b.authorizationId])).rejects.toThrow(/foreign key/);
  });

  test('un ingreso dice que fue por invitación si y solo si apunta a una autorización', async () => {
    const params = [barrioA, a.shiftId, a.postId, userId, a.lotId];
    await expect(insertIn(barrioA, ENTRY_SQL, [...params, 'authorization', null])).rejects.toThrow(/check constraint/);
    await expect(insertIn(barrioA, ENTRY_SQL, [...params, 'registry', a.authorizationId])).rejects.toThrow(
      /check constraint/,
    );
  });

  test.each([
    ['una invitación de un día con dos días de vigencia', { valid_until: '2027-03-11' }],
    ['una invitación de un día sin tope de usos', { max_uses: null }],
    ['una invitación por rango que termina antes de empezar', { kind: 'range', valid_until: '2027-03-09', max_uses: null }],
    ['una invitación por rango sin fecha de fin', { kind: 'range', valid_until: null, max_uses: null }],
    ['una permanente sin días ni horario', { kind: 'permanent', valid_until: null, max_uses: null }],
    [
      'una permanente con horario pero sin días',
      { kind: 'permanent', valid_until: null, max_uses: null, time_from: '08:00', time_until: '17:00' },
    ],
    [
      'una permanente con un día que no existe',
      { kind: 'permanent', valid_until: null, max_uses: null, weekdays: [1, 8], time_from: '08:00', time_until: '17:00' },
    ],
    [
      'una permanente sin ningún día',
      { kind: 'permanent', valid_until: null, max_uses: null, weekdays: [], time_from: '08:00', time_until: '17:00' },
    ],
    ['una anulación sin quién la hizo', { revoked_at: '2027-03-10T12:00:00Z' }],
  ])('la base rechaza %s', async (_caso, extra) => {
    await expect(authorize(barrioA, a.lotId, a.personId, extra)).rejects.toThrow(/check constraint/);
  });

  test('la base acepta una permanente con días y horario, con o sin fecha de fin', async () => {
    const permanent = { kind: 'permanent', max_uses: null, weekdays: [1, 3, 5], time_from: '08:00', time_until: '17:00' };
    await expect(authorize(barrioA, a.lotId, a.personId, { ...permanent, valid_until: null })).resolves.toEqual(
      expect.any(String),
    );
    await expect(authorize(barrioA, a.lotId, a.personId, { ...permanent, valid_until: '2027-12-31' })).resolves.toEqual(
      expect.any(String),
    );
  });

  test('una autorización se anula pero no se borra: la API no tiene permiso para quitarla', async () => {
    const remove = (table: string, column: string) =>
      db.withCommunity(barrioA, (tx) => tx.query(`delete from ${table} where ${column} = $1`, [a.authorizationId]));
    await expect(remove('authorizations', 'id')).rejects.toThrow(/permission denied/);
    await expect(remove('credentials', 'authorization_id')).rejects.toThrow(/permission denied/);
  });
});
