import { Pool } from 'pg';
import { createSuperAdmin } from '../../api/src/cli/bootstrap';
import { Database } from '../../api/src/db/database';
import { runMigrations } from '../../api/src/db/migrate';
import { E2E_OWNER_URL } from '../playwright.config';
import { resetSecondFactorStore } from './second-factor';

export const SUPER_ADMIN = { email: 'plataforma@example.com', password: 'clave-de-plataforma-e2e' };

/** Deja la base de punta a punta vacía, migrada y con un super admin para empezar. */
export default async function globalSetup(): Promise<void> {
  resetSecondFactorStore();
  const pool = new Pool({ connectionString: E2E_OWNER_URL, max: 1 });
  try {
    await pool.query('drop schema public cascade');
    await pool.query('create schema public');
    await runMigrations(pool);
    await createSuperAdmin(new Database(pool), {
      email: SUPER_ADMIN.email,
      fullName: 'Soporte de Plataforma',
      password: SUPER_ADMIN.password,
    });
  } finally {
    await pool.end();
  }
}
