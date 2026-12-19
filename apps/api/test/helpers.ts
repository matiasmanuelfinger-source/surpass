import { AppConfig } from '../src/config';
import { Pool } from 'pg';
import { Database } from '../src/db/database';

export const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ?? 'postgres://surpass:surpass@localhost:5432/surpass_test';
export const APP_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://surpass_api:surpass_api@localhost:5432/surpass_test';

/** Conexión con el rol sin privilegios que usa la API. */
export function appDatabase(): Database {
  return new Database(new Pool({ connectionString: APP_URL, max: 4 }));
}

export function ownerPool(): Pool {
  return new Pool({ connectionString: OWNER_URL, max: 2 });
}

let seq = 0;
/** Nombre único para que los archivos de prueba no choquen entre sí. */
export function unique(prefix: string): string {
  seq += 1;
  return `${prefix}-${process.pid}-${Date.now()}-${seq}`;
}

export async function createOrganization(db: Database, name = unique('org')): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'insert into organizations (name) values ($1) returning id',
    [name],
  );
  return rows[0].id;
}

export async function createCommunity(
  db: Database,
  opts: { name?: string; organizationId?: string | null } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'insert into communities (name, organization_id) values ($1, $2) returning id',
    [opts.name ?? unique('barrio'), opts.organizationId ?? null],
  );
  return rows[0].id;
}

export async function createGate(db: Database, communityId: string, name: string): Promise<string> {
  return db.withCommunity(communityId, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      'insert into gates (community_id, name) values ($1, $2) returning id',
      [communityId, name],
    );
    return rows[0].id;
  });
}

// ---- Ayudas para pruebas de la API ----
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/app';
import { hashPassword } from '../src/auth/password';
import { Role, scopeOfRole } from '../src/authz/permissions';

export const TEST_JWT_SECRET = 'secreto-solo-para-pruebas';

export async function createTestApp(overrides: Partial<AppConfig> = {}): Promise<INestApplication> {
  // El doble factor obligatorio se prueba aparte (second-factor.spec.ts): acá las cuentas de
  // administración entran solo con la contraseña.
  const app = await createApp({
    databaseUrl: APP_URL,
    jwtSecret: TEST_JWT_SECRET,
    logger: false,
    requireSecondFactor: false,
    ...overrides,
  });
  await app.init();
  return app;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
}

/** Crea un usuario con contraseña y, si se indica, un rol en su ámbito natural. */
export async function createUser(
  db: Database,
  opts: {
    role?: Role;
    organizationId?: string;
    communityId?: string;
    isActive?: boolean;
  } = {},
): Promise<TestUser> {
  const email = `${unique('user')}@example.com`;
  const password = 'Clave-de-prueba-123';
  const { rows } = await db.query<{ id: string }>(
    'insert into users (email, full_name, password_hash, is_active) values ($1, $2, $3, $4) returning id',
    [email, 'Usuario de Prueba', await hashPassword(password), opts.isActive ?? true],
  );
  const id = rows[0].id;
  if (opts.role) {
    const scope = scopeOfRole(opts.role);
    await db.query(
      'insert into role_assignments (user_id, role, scope, organization_id, community_id) values ($1, $2, $3, $4, $5)',
      [
        id,
        opts.role,
        scope,
        scope === 'organization' ? opts.organizationId : null,
        scope === 'community' ? opts.communityId : null,
      ],
    );
  }
  return { id, email, password };
}

export async function login(app: INestApplication, user: TestUser): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email: user.email, password: user.password })
    .expect(200);
  return res.body.accessToken;
}
