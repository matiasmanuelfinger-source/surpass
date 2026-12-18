import { Pool } from 'pg';
import { Database } from '../src/db/database';
import { APP_URL, appDatabase, createCommunity, createGate, ownerPool } from './helpers';

describe('aislamiento de datos por barrio', () => {
  let db: Database;
  let owner: Pool;
  let barrioA: string;
  let barrioB: string;

  beforeAll(async () => {
    db = appDatabase();
    owner = ownerPool();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    await createGate(db, barrioA, 'Acceso principal A');
    await createGate(db, barrioB, 'Acceso principal B');
  });

  afterAll(async () => {
    await db.close();
    await owner.end();
  });

  test('con un barrio en contexto solo se ven las filas de ese barrio', async () => {
    const names = await db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ name: string }>('select name from gates');
      return rows.map((r) => r.name);
    });
    expect(names).toEqual(['Acceso principal A']);
  });

  test('sin barrio en contexto no se ve ninguna fila', async () => {
    const { rows } = await db.query('select name from gates');
    expect(rows).toEqual([]);
  });

  test('no se puede insertar una fila a nombre de otro barrio', async () => {
    const insertIntoB = db.withCommunity(barrioA, (tx) =>
      tx.query('insert into gates (community_id, name) values ($1, $2)', [barrioB, 'Intruso']),
    );
    await expect(insertIntoB).rejects.toThrow(/row-level security/);
  });

  test('no se puede mover una fila propia a otro barrio', async () => {
    const move = db.withCommunity(barrioA, (tx) =>
      tx.query('update gates set community_id = $1', [barrioB]),
    );
    await expect(move).rejects.toThrow(/row-level security/);
  });

  test('el barrio en contexto no queda pegado a la conexión al terminar', async () => {
    const single = new Database(new Pool({ connectionString: APP_URL, max: 1 }));
    try {
      await single.withCommunity(barrioA, (tx) => tx.query('select 1'));
      const { rows } = await single.query('select name from gates');
      expect(rows).toEqual([]);
    } finally {
      await single.close();
    }
  });

  test('ni el dueño del esquema saltea el aislamiento', async () => {
    const { rows } = await owner.query('select name from gates');
    expect(rows).toEqual([]);
  });

  test('un error dentro de la operación deshace todos sus cambios', async () => {
    const failing = db.withCommunity(barrioA, async (tx) => {
      await tx.query('insert into gates (community_id, name) values ($1, $2)', [barrioA, 'Temporal']);
      throw new Error('falla a propósito');
    });
    await expect(failing).rejects.toThrow('falla a propósito');
    const count = await db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ n: string }>("select count(*) as n from gates where name = 'Temporal'");
      return Number(rows[0].n);
    });
    expect(count).toBe(0);
  });
});

describe('registro de auditoría', () => {
  let owner: Pool;
  beforeAll(() => {
    owner = ownerPool();
  });
  afterAll(async () => {
    await owner.end();
  });

  test('una entrada escrita no se puede modificar ni borrar, ni siquiera como dueño', async () => {
    const { rows } = await owner.query<{ id: string }>(
      "insert into audit_log (action, entity) values ('prueba', 'test') returning id",
    );
    await expect(owner.query('update audit_log set action = $1 where id = $2', ['otra', rows[0].id])).rejects.toThrow(
      /audit_log/,
    );
    await expect(owner.query('delete from audit_log where id = $1', [rows[0].id])).rejects.toThrow(/audit_log/);
  });
});

describe('integridad entre barrios', () => {
  let db: Database;
  let barrioA: string;
  let barrioB: string;

  beforeAll(async () => {
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
  });

  afterAll(async () => {
    await db.close();
  });

  const insertIn = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id);

  test('un puesto no puede colgar de un acceso de otro barrio', async () => {
    const gateOfB = await createGate(db, barrioB, 'Acceso de B');
    const attempt = insertIn(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gateOfB, 'Puesto cruzado'],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test('un vínculo no puede unir un lote de un barrio con una persona de otro', async () => {
    const lotOfA = await insertIn(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '101',
    ]);
    const personOfB = await insertIn(
      barrioB,
      'insert into persons (community_id, full_name) values ($1, $2) returning id',
      [barrioB, 'Persona de B'],
    );
    const attempt = insertIn(
      barrioA,
      "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner') returning id",
      [barrioA, lotOfA, personOfB],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test('un vehículo no puede asociarse a un lote de otro barrio', async () => {
    const lotOfB = await insertIn(barrioB, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioB,
      '202',
    ]);
    const attempt = insertIn(
      barrioA,
      'insert into vehicles (community_id, lot_id, plate) values ($1, $2, $3) returning id',
      [barrioA, lotOfB, 'AB123CD'],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test.each(['lots', 'persons', 'lot_links', 'vehicles', 'pets'])(
    'la tabla %s no muestra filas sin barrio en contexto, ni al dueño del esquema',
    async (table) => {
      const owner = ownerPool();
      try {
        const asApp = await db.query(`select 1 from ${table}`);
        const asOwner = await owner.query(`select 1 from ${table}`);
        expect(asApp.rows).toEqual([]);
        expect(asOwner.rows).toEqual([]);
        const { rows } = await owner.query<{ forced: boolean }>(
          'select relrowsecurity and relforcerowsecurity as forced from pg_class where relname = $1',
          [table],
        );
        expect(rows[0].forced).toBe(true);
      } finally {
        await owner.end();
      }
    },
  );

  test('el mismo DNI puede existir en dos barrios, pero no dos veces en uno', async () => {
    const sql = 'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id';
    await insertIn(barrioA, sql, [barrioA, 'Ana en A', '30111222']);
    await expect(insertIn(barrioB, sql, [barrioB, 'Ana en B', '30111222'])).resolves.toEqual(expect.any(String));
    await expect(insertIn(barrioA, sql, [barrioA, 'Ana repetida', '30111222'])).rejects.toThrow(/duplicate key/);
  });
});
