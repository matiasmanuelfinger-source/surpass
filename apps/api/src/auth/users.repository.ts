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
  session_version: number;
  totp_enabled_at: Date | null;
}

@Injectable()
export class UsersRepository {
  constructor(private readonly db: Database) {}

  async findCredentialsByEmail(
    email: string,
  ): Promise<{
    id: string;
    passwordHash: string | null;
    isActive: boolean;
    sessionVersion: number;
    secondFactor: boolean;
  } | null> {
    const { rows } = await this.db.query<UserRow>(
      'select id, password_hash, is_active, session_version, totp_enabled_at from users where lower(email) = lower($1)',
      [email],
    );
    if (!rows[0]) return null;
    return {
      id: rows[0].id,
      passwordHash: rows[0].password_hash,
      isActive: rows[0].is_active,
      sessionVersion: rows[0].session_version,
      secondFactor: rows[0].totp_enabled_at !== null,
    };
  }

  /**
   * Usuario activo con sus asignaciones de rol, o null si no existe, está desactivado o la sesión
   * es de una versión anterior (la persona cambió su contraseña después de abrirla).
   */
  async findActiveWithAssignments(userId: string, sessionVersion: number): Promise<AuthUser | null> {
    const { rows } = await this.db.query<UserRow>(
      'select id, email, full_name, totp_enabled_at from users where id = $1 and is_active and session_version = $2',
      [userId, sessionVersion],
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
      secondFactorEnabledAt: rows[0].totp_enabled_at,
    };
  }
}
