import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { parseBody } from '../common/http';
import { APP_CONFIG, AppConfig } from '../config';
import { Database } from '../db/database';
import { MIN_PASSWORD_LENGTH, hashActivationToken } from './activation';
import { AuthUser, CurrentUser, Public } from './current-user';
import { hashPassword, verifyPassword } from './password';
import { signAccessToken } from './tokens';
import { UsersRepository } from './users.repository';

const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });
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
    const user = await this.users.findCredentialsByEmail(email);
    const passwordOk = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user || !user.isActive || !user.passwordHash || !passwordOk) {
      throw new UnauthorizedException('Correo o contraseña incorrectos');
    }
    return { accessToken: signAccessToken(user.id, this.config.jwtSecret) };
  }

  /**
   * Fija la contraseña de una cuenta nueva con el enlace de un solo uso que generó quien la dio
   * de alta. Nunca cambia una contraseña existente.
   */
  @Public()
  @Post('auth/activate')
  @HttpCode(200)
  async activate(@Body() body: unknown) {
    const { token, password } = parseBody(activateSchema, body);
    const tokenHash = hashActivationToken(token);
    // Se verifica antes de calcular el hash de la contraseña, que es caro a propósito.
    const pending = await this.db.query(
      'select 1 from account_activations where token_hash = $1 and used_at is null and expires_at > now()',
      [tokenHash],
    );
    if (!pending.rows[0]) throw new BadRequestException(INVALID_LINK);
    const passwordHash = await hashPassword(password);
    return this.db.transaction(async (tx) => {
      const used = await tx.query<{ user_id: string }>(
        `update account_activations set used_at = now()
          where token_hash = $1 and used_at is null and expires_at > now() returning user_id`,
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

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }
}
