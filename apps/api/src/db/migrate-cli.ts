import { Pool } from 'pg';
import { runMigrations } from './migrate';

/** Uso: MIGRATION_DATABASE_URL=... pnpm migrate */
async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('Definí MIGRATION_DATABASE_URL (conexión del dueño del esquema)');
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const applied = await runMigrations(pool);
    console.log(applied.length ? `Migraciones aplicadas: ${applied.join(', ')}` : 'La base ya estaba al día');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
