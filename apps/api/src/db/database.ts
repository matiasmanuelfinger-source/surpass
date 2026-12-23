import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

/** Lo que una operación puede hacer dentro de una transacción. */
export interface Tx {
  query<R extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<R>>;
}

/** Lo que espera a que la transacción se confirme, por transacción abierta. */
const pending = new WeakMap<Tx, (() => void)[]>();

/**
 * Deja algo para después de confirmar la transacción (un aviso al teléfono, por ejemplo): si la
 * transacción se deshace, no pasa. Fuera de una transacción de `Database`, corre enseguida.
 */
export function afterCommit(tx: Tx, fn: () => void): void {
  const list = pending.get(tx);
  if (list) list.push(fn);
  else fn();
}

/**
 * Acceso a PostgreSQL con el rol sin privilegios de la API.
 *
 * - `query` y `transaction` trabajan sin barrio en contexto: sirven para tablas de plataforma
 *   (organizaciones, barrios, usuarios, roles). Las tablas de un barrio se ven vacías.
 * - `withCommunity` fija el barrio para una transacción. Es la única forma de leer o escribir
 *   datos de un barrio, y la base rechaza cualquier fila de otro.
 */
export class Database {
  constructor(private readonly pool: Pool) {}

  query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
    return this.pool.query<R>(sql, params);
  }

  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(null, fn);
  }

  withCommunity<T>(communityId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(communityId, fn);
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  private async run<T>(communityId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('begin');
      if (communityId !== null) {
        // El tercer argumento (true) limita el valor a esta transacción: al terminar, la conexión
        // vuelve al pool sin barrio en contexto.
        await client.query("select set_config('app.community_id', $1, true)", [communityId]);
      }
      const tx: Tx = { query: (sql, params = []) => client.query(sql, params) };
      const later: (() => void)[] = [];
      pending.set(tx, later);
      const result = await fn(tx);
      await client.query('commit');
      pending.delete(tx);
      for (const run of later) run();
      return result;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
