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
