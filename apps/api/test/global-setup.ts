import { Pool } from 'pg';
import { runMigrations } from '../src/db/migrate';
import { OWNER_URL } from './helpers';

/** Deja la base de pruebas vacía y aplica todas las migraciones antes de correr la suite. */
export default async function globalSetup(): Promise<void> {
  const pool = new Pool({ connectionString: OWNER_URL, max: 1 });
  try {
    await pool.query('drop schema if exists public cascade');
    await pool.query('create schema public');
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
