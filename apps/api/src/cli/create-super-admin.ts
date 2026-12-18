import { Pool } from 'pg';
import { Database } from '../db/database';
import { createSuperAdmin } from './bootstrap';

/** Uso: SUPER_ADMIN_EMAIL=... SUPER_ADMIN_NAME=... SUPER_ADMIN_PASSWORD=... pnpm create-super-admin */
async function main(): Promise<void> {
  const { DATABASE_URL, SUPER_ADMIN_EMAIL, SUPER_ADMIN_NAME, SUPER_ADMIN_PASSWORD } = process.env;
  if (!DATABASE_URL || !SUPER_ADMIN_EMAIL || !SUPER_ADMIN_NAME || !SUPER_ADMIN_PASSWORD) {
    throw new Error('Definí DATABASE_URL, SUPER_ADMIN_EMAIL, SUPER_ADMIN_NAME y SUPER_ADMIN_PASSWORD');
  }
  const db = new Database(new Pool({ connectionString: DATABASE_URL }));
  try {
    await createSuperAdmin(db, { email: SUPER_ADMIN_EMAIL, fullName: SUPER_ADMIN_NAME, password: SUPER_ADMIN_PASSWORD });
    console.log(`Super admin creado: ${SUPER_ADMIN_EMAIL}`);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
