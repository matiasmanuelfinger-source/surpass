import { Pool } from 'pg';
import { Database } from '../db/database';
import { resetSecondFactor } from './bootstrap';

/** Uso: CUENTA=correo@ejemplo.com pnpm reset-second-factor */
async function main(): Promise<void> {
  const { DATABASE_URL, CUENTA } = process.env;
  if (!DATABASE_URL || !CUENTA) throw new Error('Definí DATABASE_URL y CUENTA (el correo de la cuenta)');
  const db = new Database(new Pool({ connectionString: DATABASE_URL }));
  try {
    await resetSecondFactor(db, CUENTA);
    console.log(`Se quitó el doble factor de ${CUENTA}. Al entrar con su contraseña lo vuelve a activar.`);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
