import { Database } from '../src/db/database';
import { appDatabase, createCommunity, createGate, createUser } from './helpers';

describe('pedidos de consulta al lote: integridad en la base', () => {
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let userId: string;
  let a: { lotId: string; personId: string; postId: string; shiftId: string };
  let b: { lotId: string; personId: string; postId: string; shiftId: string };

  const run = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id as string);

  /** Pedido de consulta; `extra` pisa columnas para armar los casos inválidos. */
  const request = (communityId: string, from: typeof a, extra: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      community_id: communityId,
      lot_id: from.lotId,
      visitor_name: 'Visita de Prueba',
      category: 'visit',
      shift_id: from.shiftId,
      guard_post_id: from.postId,
      guard_user_id: userId,
      call_after: new Date(Date.now() + 60_000),
      expires_at: new Date(Date.now() + 600_000),
      ...extra,
    };
    const columns = Object.keys(row);
    return run(
      communityId,
      `insert into consultation_requests (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      columns.map((c) => row[c]),
    );
  };

  /** Respuesta asentada en `consultations`. */
  const answer = (communityId: string, from: typeof a, extra: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      community_id: communityId,
      lot_id: from.lotId,
      visitor_name: 'Visita de Prueba',
      outcome: 'approved',
      answered_by_person_id: from.personId,
      answered_by_name: 'Titular del Lote',
      shift_id: from.shiftId,
      guard_user_id: userId,
      ...extra,
    };
    const columns = Object.keys(row);
    return run(
      communityId,
      `insert into consultations (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      columns.map((c) => row[c]),
    );
  };

  const seed = async (communityId: string) => {
    const lotId = await run(communityId, 'insert into lots (community_id, code) values ($1, $2) returning id', [communityId, '10']);
    const personId = await run(communityId, 'insert into persons (community_id, full_name) values ($1, $2) returning id', [
      communityId,
      'Titular del Lote',
    ]);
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
    return { lotId, personId, postId, shiftId };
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

  test('un pedido no puede ser por un lote, una persona, un turno ni un puesto de otro barrio', async () => {
    await expect(request(barrioA, a)).resolves.toEqual(expect.any(String));
    await expect(request(barrioA, { ...a, lotId: b.lotId })).rejects.toThrow(/foreign key/);
    await expect(request(barrioA, a, { person_id: b.personId })).rejects.toThrow(/foreign key/);
    await expect(request(barrioA, { ...a, shiftId: b.shiftId })).rejects.toThrow(/foreign key/);
    await expect(request(barrioA, { ...a, postId: b.postId })).rejects.toThrow(/foreign key/);
  });

  test.each([
    ['sin nombre de la visita', { visitor_name: '  ' }],
    ['con un tipo de ingreso que no se consulta', { category: 'resident' }],
    ['con más de 50 acompañantes', { companions: 51 }],
    ['con una foto vacía', { photo: Buffer.alloc(0) }],
    ['con una foto de más de 400 KB', { photo: Buffer.alloc(400_001, 1) }],
    ['que deja de poder responderse antes de que la guardia llame', { expires_at: new Date(Date.now() + 1_000) }],
  ])('la base rechaza un pedido %s', async (_caso, extra) => {
    await expect(request(barrioA, a, extra)).rejects.toThrow(/check constraint/);
  });

  test('la API puede cancelar un pedido, pero no cambiarle otro dato ni quitarlo', async () => {
    const id = await request(barrioA, a);
    const cancel = 'update consultation_requests set cancelled_at = now() where id = $1 returning id';
    await expect(run(barrioA, cancel, [id])).resolves.toBe(id);
    const rename = `update consultation_requests set visitor_name = 'Otro' where id = $1`;
    await expect(run(barrioA, rename, [id])).rejects.toThrow(/permission denied/);
    const extend = `update consultation_requests set expires_at = now() + interval '1 day' where id = $1`;
    await expect(run(barrioA, extend, [id])).rejects.toThrow(/permission denied/);
    const remove = ['delete', 'from consultation_requests where id = $1'].join(' ');
    await expect(run(barrioA, remove, [id])).rejects.toThrow(/permission denied/);
  });

  test('un pedido admite una sola respuesta: vale la primera', async () => {
    const id = await request(barrioA, a);
    await expect(answer(barrioA, a, { channel: 'portal', request_id: id })).resolves.toEqual(expect.any(String));
    await expect(answer(barrioA, a, { channel: 'portal', request_id: id, outcome: 'rejected' })).rejects.toThrow(/duplicate key/);
  });

  test('una respuesta por el portal apunta a su pedido, y una por teléfono a ninguno', async () => {
    const id = await request(barrioA, a);
    await expect(answer(barrioA, a, { channel: 'portal' })).rejects.toThrow(/check constraint/);
    await expect(answer(barrioA, a, { channel: 'phone', request_id: id })).rejects.toThrow(/check constraint/);
    await expect(answer(barrioA, a, { channel: 'phone' })).resolves.toEqual(expect.any(String));
  });

  test('una respuesta no puede apuntar al pedido de otro barrio', async () => {
    const ofB = await request(barrioB, b);
    await expect(answer(barrioA, a, { channel: 'portal', request_id: ofB })).rejects.toThrow(/foreign key/);
  });
});
