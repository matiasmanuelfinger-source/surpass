import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { parseBody } from '../common/http';
import { APP_CONFIG, AppConfig } from '../config';
import { Database } from '../db/database';
import { MIN_PASSWORD_LENGTH, hashActivationToken } from './activation';
import { AuthUser, CurrentSession, CurrentUser, Public } from './current-user';
import {
  LOGIN_BLOCKED,
  LOGIN_WINDOW_MINUTES,
  MAX_FAILED_LOGINS,
  clearLoginAttempts,
  loginKey,
  reserveLoginAttempt,
} from './login-attempts';
import { hashPassword, verifyPassword } from './password';
import { revokeSession } from './sessions';
import { Session, signAccessToken } from './tokens';
import { UsersRepository } from './users.repository';

// Los máximos evitan gastar una verificación, que es cara, en algo que no puede ser una cuenta.
const loginSchema = z.object({ email: z.string().min(1).max(320), password: z.string().min(1).max(200) });
const activateSchema = z.object({
  token: z.string().min(1).max(200),
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`)
    .max(200),
});
const INVALID_LINK = 'El enlace no es válido o ya venció. Pedí uno nuevo a la administración.';

@Controller()
export class AuthController {
  /** Hash de relleno: se verifica contra él cuando el correo no existe, para que ese caso tarde lo mismo. */
  private readonly dummyHash = hashPassword('relleno-para-igualar-tiempos');

  constructor(
    private readonly users: UsersRepository,
    private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown) {
    const { email, password } = parseBody(loginSchema, body);
    // El freno es por correo, exista o no la cuenta: así no revela qué cuentas hay.
    const key = loginKey(email, this.config.jwtSecret);
    const attempt = await reserveLoginAttempt(this.db, key);
    if (attempt.blocked) throw new HttpException(LOGIN_BLOCKED, HttpStatus.TOO_MANY_REQUESTS);

    const user = await this.users.findCredentialsByEmail(email);
    const passwordOk = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user || !user.isActive || !user.passwordHash || !passwordOk) {
      if (attempt.reachesLimit && user) {
        // Nadie ingresó: no hay quién figure como autor. Queda sobre qué cuenta fue.
        await this.db.transaction((tx) =>
          writeAudit(tx, {
            actorUserId: null,
            communityId: null,
            action: 'auth.login_blocked',
            entity: 'user',
            entityId: user.id,
            detail: { failedAttempts: MAX_FAILED_LOGINS, minutes: LOGIN_WINDOW_MINUTES },
          }),
        );
      }
      throw new UnauthorizedException('Correo o contraseña incorrectos');
    }
    await clearLoginAttempts(this.db, key);
    return { accessToken: signAccessToken(user.id, this.config.jwtSecret, user.sessionVersion) };
  }

  /** Salir: el token de esta sesión deja de servir. Las otras sesiones de la persona siguen. */
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@CurrentSession() session: Session): Promise<void> {
    await revokeSession(this.db, session);
  }

  /**
   * Fija la contraseña de una cuenta nueva con el enlace de un solo uso que generó quien la dio
   * de alta. Nunca cambia una contraseña existente.
   */
  /**
   * Cerrar todas mis sesiones: las de todos los dispositivos, también esta. La contraseña no
   * cambia; para seguir, se ingresa de nuevo.
   */
  @Post('auth/logout-all')
  @HttpCode(204)
  async logoutAll(@CurrentUser() user: AuthUser): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query('update users set session_version = session_version + 1 where id = $1', [user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'account.sessions_closed',
        entity: 'user',
        entityId: user.id,
      });
    });
  }

  @Public()
  @Post('auth/activate')
  @HttpCode(200)
  async activate(@Body() body: unknown) {
    const { token, password } = parseBody(activateSchema, body);
    const tokenHash = hashActivationToken(token);
    // Se verifica antes de calcular el hash de la contraseña, que es caro a propósito.
    const pending = await this.db.query(
      `select 1 from account_activations
        where token_hash = $1 and purpose = 'activation' and used_at is null and expires_at > now()`,
      [tokenHash],
    );
    if (!pending.rows[0]) throw new BadRequestException(INVALID_LINK);
    const passwordHash = await hashPassword(password);
    return this.db.transaction(async (tx) => {
      const used = await tx.query<{ user_id: string }>(
        `update account_activations set used_at = now()
          where token_hash = $1 and purpose = 'activation' and used_at is null and expires_at > now()
          returning user_id`,
        [tokenHash],
      );
      if (!used.rows[0]) throw new BadRequestException(INVALID_LINK);
      const account = await tx.query<{ email: string }>(
        'update users set password_hash = $2 where id = $1 and password_hash is null and is_active returning email',
        [used.rows[0].user_id, passwordHash],
      );
      if (!account.rows[0]) throw new BadRequestException(INVALID_LINK);
      await writeAudit(tx, {
        actorUserId: used.rows[0].user_id,
        communityId: null,
        action: 'account.activate',
        entity: 'user',
        entityId: used.rows[0].user_id,
      });
      return { email: account.rows[0].email };
    });
  }

  /**
   * Cambia la contraseña de una cuenta ya activada con el enlace de un solo uso que generó quien
   * administra a esa persona. Cierra todas sus sesiones abiertas y levanta el freno por intentos
   * fallidos, que suele ser el motivo por el que se pide.
   */
  @Public()
  @Post('auth/reset-password')
  @HttpCode(200)
  async resetPassword(@Body() body: unknown) {
    const { token, password } = parseBody(activateSchema, body);
    const tokenHash = hashActivationToken(token);
    // Se verifica antes de calcular el hash de la contraseña, que es caro a propósito.
    const pending = await this.db.query(
      `select 1 from account_activations
        where token_hash = $1 and purpose = 'password_reset' and used_at is null and expires_at > now()`,
      [tokenHash],
    );
    if (!pending.rows[0]) throw new BadRequestException(INVALID_LINK);
    const passwordHash = await hashPassword(password);
    const email = await this.db.transaction(async (tx) => {
      const used = await tx.query<{ user_id: string }>(
        `update account_activations set used_at = now()
          where token_hash = $1 and purpose = 'password_reset' and used_at is null and expires_at > now()
          returning user_id`,
        [tokenHash],
      );
      if (!used.rows[0]) throw new BadRequestException(INVALID_LINK);
      const account = await tx.query<{ email: string }>(
        `update users set password_hash = $2, session_version = session_version + 1
          where id = $1 and password_hash is not null and is_active returning email`,
        [used.rows[0].user_id, passwordHash],
      );
      if (!account.rows[0]) throw new BadRequestException(INVALID_LINK);
      await writeAudit(tx, {
        actorUserId: used.rows[0].user_id,
        communityId: null,
        action: 'account.password_reset',
        entity: 'user',
        entityId: used.rows[0].user_id,
      });
      return account.rows[0].email;
    });
    await clearLoginAttempts(this.db, loginKey(email, this.config.jwtSecret));
    return { email };
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }
}
