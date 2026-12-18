import { Injectable } from '@nestjs/common';
import { Assignment } from '../authz/permissions';
import { Database } from '../db/database';
import { AuthUser } from './current-user';

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string | null;
  is_active: boolean;
}

@Injectable()
export class UsersRepository {
  constructor(private readonly db: Database) {}

  async findCredentialsByEmail(email: string): Promise<{ id: string; passwordHash: string | null; isActive: boolean } | null> {
    const { rows } = await this.db.query<UserRow>(
      'select id, password_hash, is_active from users where lower(email) = lower($1)',
      [email],
    );
    return rows[0] ? { id: rows[0].id, passwordHash: rows[0].password_hash, isActive: rows[0].is_active } : null;
  }

  /** Usuario activo con sus asignaciones de rol, o null si no existe o está desactivado. */
  async findActiveWithAssignments(userId: string): Promise<AuthUser | null> {
    const { rows } = await this.db.query<UserRow>(
      'select id, email, full_name from users where id = $1 and is_active',
      [userId],
    );
    if (!rows[0]) return null;
    const assignments = await this.db.query<{
      role: Assignment['role'];
      scope: Assignment['scope'];
      organization_id: string | null;
      community_id: string | null;
    }>(
      'select role, scope, organization_id, community_id from role_assignments where user_id = $1 order by created_at, id',
      [userId],
    );
    return {
      id: rows[0].id,
      email: rows[0].email,
      fullName: rows[0].full_name,
      assignments: assignments.rows.map((a) => ({
        role: a.role,
        scope: a.scope,
        organizationId: a.organization_id,
        communityId: a.community_id,
      })),
    };
  }
}
