import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { parseBody } from '../common/http';
import { APP_CONFIG, AppConfig } from '../config';
import { Database } from '../db/database';
import { MIN_PASSWORD_LENGTH, hashActivationToken } from './activation';
import { AuthUser, CurrentSession, CurrentUser, Public } from './current-user';
import {
  CLIENT_IP_HEADER,
  LOGIN_WINDOW_MINUTES,
  MAX_FAILED_LOGINS,
  addressKey,
  clearLoginAttempts,
  loginAddress,
  loginKey,
  reserveLoginAttempt,
} from './login-attempts';
import { createHmac, randomBytes } from 'crypto';
import { needsSecondFactor } from '../authz/permissions';
import { hashPassword, verifyPassword } from './password';
import {
  BAD_CHALLENGE,
  BAD_CODE,
  SecondFactorKeys,
  WithoutSecondFactor,
  asRecoveryCode,
  newRecoveryCodes,
  recoveryCodeHash,
} from './second-factor';
import { base32Encode, matchingStep, otpauthUrl, stepOf } from './totp';
import { revokeSession } from './sessions';
import { Session, signAccessToken } from './tokens';
import { UsersRepository } from './users.repository';

// Los máximos evitan gastar una verificación, que es cara, en algo que no puede ser una cuenta.
const passwordHelpSchema = z.object({
  email: z.string().trim().max(320).email('Escribí el correo con el que entrás'),
});
/** Minutos en los que un segundo pedido del mismo correo no suma otro. */
const PASSWORD_HELP_REPEAT_MINUTES = 15;
const PASSWORD_HELP_SENT =
  'Si ese correo tiene una cuenta, la administración de tu barrio ya sabe que pediste cambiar la contraseña. Te va a mandar un enlace.';
const loginSchema = z.object({ email: z.string().min(1).max(320), password: z.string().min(1).max(200) });
const activateSchema = z.object({
  token: z.string().min(1).max(200),
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`)
    .max(200),
});
const codeSchema = z.object({ code: z.string().min(1).max(40) });
const secondStepSchema = z.object({ challenge: z.string().min(1).max(2000), code: z.string().min(1).max(40) });
const INVALID_LINK = 'El enlace no es válido o ya venció. Pedí uno nuevo a la administración.';

@Controller()
export class AuthController {
  /** Hash de relleno: se verifica contra él cuando el correo no existe, para que ese caso tarde lo mismo. */
  private readonly dummyHash = hashPassword('relleno-para-igualar-tiempos');

  constructor(
    private readonly users: UsersRepository,
    private readonly db: Database,
    private readonly keys: SecondFactorKeys,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Huella para contar los códigos equivocados de una persona, aparte de los de su contraseña. */
  private secondFactorKey(userId: string): string {
    return createHmac('sha256', this.config.jwtSecret).update(`second-factor-attempt:${userId}`).digest('hex');
  }

  /**
   * Para un monitor externo (y el chequeo de Docker): 200 si la API anda y la base contesta, 503
   * si no. No dice nada más.
   */
  @Public()
  @Get('health')
  async health(@Res({ passthrough: true }) res: Response) {
    try {
      await this.db.query('select 1');
      return { status: 'ok', database: 'ok' };
    } catch {
      res.status(503);
      return { status: 'error', database: 'error' };
    }
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Headers(CLIENT_IP_HEADER) clientIp?: string) {
    const { email, password } = parseBody(loginSchema, body);
    // El freno es por correo, exista o no la cuenta: así no revela qué cuentas hay. Con un proxy
    // de confianza adelante, también por la dirección de red de quien intenta.
    const key = loginKey(email, this.config.jwtSecret);
    const address = this.config.trustClientIp ? loginAddress(clientIp) : null;
    const attempt = await reserveLoginAttempt(this.db, key, address && addressKey(address, this.config.jwtSecret));
    if (attempt.blocked) throw new HttpException(attempt.message, HttpStatus.TOO_MANY_REQUESTS);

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
    // Con doble factor, la contraseña sola no abre la sesión: falta el código de la app.
    if (user.secondFactor) {
      return { secondFactor: true, challenge: this.keys.signChallenge(user.id, user.sessionVersion) };
    }
    return { accessToken: signAccessToken(user.id, this.config.jwtSecret, user.sessionVersion) };
  }

  /**
   * Segundo paso del ingreso: el código de la app o uno de recuperación. Cinco equivocados en
   * 15 minutos frenan a esa persona. Un código de la app sirve una sola vez; uno de recuperación,
   * también.
   */
  @Public()
  @Post('auth/login/second-factor')
  @HttpCode(200)
  async loginSecondFactor(@Body() body: unknown) {
    const { challenge, code } = parseBody(secondStepSchema, body);
    const pending = this.keys.verifyChallenge(challenge);
    if (!pending) throw new UnauthorizedException(BAD_CHALLENGE);
    const key = this.secondFactorKey(pending.userId);
    const attempt = await reserveLoginAttempt(this.db, key);
    if (attempt.blocked) throw new HttpException(attempt.message, HttpStatus.TOO_MANY_REQUESTS);

    const { rows } = await this.db.query<{ totp_secret: Buffer | null; email: string }>(
      `select totp_secret, email from users
        where id = $1 and is_active and session_version = $2 and totp_enabled_at is not null`,
      [pending.userId, pending.sessionVersion],
    );
    if (!rows[0]?.totp_secret) throw new UnauthorizedException(BAD_CHALLENGE);

    const recovery = asRecoveryCode(code);
    const passed = await this.db.transaction(async (tx) => {
      if (recovery) {
        const used = await tx.query(
          `update recovery_codes set used_at = now()
            where user_id = $1 and code_hash = $2 and used_at is null`,
          [pending.userId, recoveryCodeHash(recovery)],
        );
        if (used.rowCount === 0) return false;
        await writeAudit(tx, {
          actorUserId: pending.userId,
          communityId: null,
          action: 'account.recovery_code_used',
          entity: 'user',
          entityId: pending.userId,
        });
        return true;
      }
      const secret = this.keys.open(pending.userId, rows[0].totp_secret!);
      const step = secret ? matchingStep(secret, code, stepOf()) : null;
      if (step === null) return false;
      // Un código ya usado (o uno anterior al último usado) no vale: se anota el momento usado.
      const fresh = await tx.query(
        `update users set totp_last_step = $2
          where id = $1 and (totp_last_step is null or totp_last_step < $2)`,
        [pending.userId, step],
      );
      return fresh.rowCount === 1;
    });
    if (!passed) throw new UnauthorizedException(BAD_CODE);
    await clearLoginAttempts(this.db, key);
    return { accessToken: signAccessToken(pending.userId, this.config.jwtSecret, pending.sessionVersion) };
  }

  /**
   * Clave nueva para la app de códigos: se muestra como QR y como texto. Queda pendiente hasta que
   * la persona la confirma con un código; pedirla otra vez reemplaza la anterior.
   */
  @WithoutSecondFactor()
  @Post('auth/second-factor/setup')
  async setupSecondFactor(@CurrentUser() user: AuthUser) {
    if (user.secondFactorEnabledAt) throw new ConflictException('Ya tenés el doble factor activado.');
    const secret = randomBytes(20);
    await this.db.query('update users set totp_secret = $2 where id = $1 and totp_enabled_at is null', [
      user.id,
      this.keys.seal(user.id, secret),
    ]);
    const text = base32Encode(secret);
    return { secret: text, otpauthUrl: otpauthUrl(user.email, text) };
  }

  /**
   * Confirma la clave con un código de la app y activa el doble factor. Cierra las demás sesiones
   * (las abrieron sin código), devuelve una sesión nueva para seguir y diez códigos de
   * recuperación, que se ven solo esta vez.
   */
  @WithoutSecondFactor()
  @Post('auth/second-factor/enable')
  @HttpCode(200)
  async enableSecondFactor(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { code } = parseBody(codeSchema, body);
    const { rows } = await this.db.query<{ totp_secret: Buffer | null; enabled: boolean }>(
      'select totp_secret, totp_enabled_at is not null as enabled from users where id = $1',
      [user.id],
    );
    if (rows[0]?.enabled) throw new ConflictException('Ya tenés el doble factor activado.');
    if (!rows[0]?.totp_secret) throw new ConflictException('Primero pedí la clave para la app.');
    const secret = this.keys.open(user.id, rows[0].totp_secret);
    const step = secret ? matchingStep(secret, code, stepOf()) : null;
    if (step === null) throw new BadRequestException(BAD_CODE);

    const recoveryCodes = newRecoveryCodes();
    const version = await this.db.transaction(async (tx) => {
      const updated = await tx.query<{ session_version: number }>(
        `update users set totp_enabled_at = now(), totp_last_step = $2, session_version = session_version + 1
          where id = $1 and totp_enabled_at is null returning session_version`,
        [user.id, step],
      );
      if (!updated.rows[0]) throw new ConflictException('Ya tenés el doble factor activado.');
      await tx.query('delete from recovery_codes where user_id = $1', [user.id]);
      for (const recoveryCode of recoveryCodes) {
        await tx.query('insert into recovery_codes (user_id, code_hash) values ($1, $2)', [
          user.id,
          recoveryCodeHash(recoveryCode),
        ]);
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'account.second_factor_enabled',
        entity: 'user',
        entityId: user.id,
      });
      return updated.rows[0].session_version;
    });
    return { accessToken: signAccessToken(user.id, this.config.jwtSecret, version), recoveryCodes };
  }

  /** Salir: el token de esta sesión deja de servir. Las otras sesiones de la persona siguen. */
  @WithoutSecondFactor()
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
  @WithoutSecondFactor()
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
  /**
   * «Olvidé mi contraseña» desde el ingreso. Le avisa a la administración de cada barrio donde la
   * persona tiene un rol, que lo ve en Usuarios y le genera el enlace. Responde siempre lo mismo,
   * exista o no la cuenta. Un pedido repetido en 15 minutos no suma otro.
   */
  @Public()
  @Post('auth/password-help')
  @HttpCode(202)
  async passwordHelp(@Body() body: unknown) {
    const { email } = parseBody(passwordHelpSchema, body);
    const { rows } = await this.db.query<{ id: string; communities: string[] }>(
      `select u.id, array_agg(distinct ra.community_id) as communities
         from users u join role_assignments ra on ra.user_id = u.id
        where lower(u.email) = lower($1) and u.password_hash is not null and u.is_active and ra.community_id is not null
        group by u.id`,
      [email],
    );
    for (const account of rows) {
      for (const communityId of account.communities) {
        await this.db.withCommunity(communityId, async (tx) => {
          await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`password-help:${account.id}`]);
          const recent = await tx.query(
            `select 1 from password_help_requests
              where user_id = $1 and created_at > now() - make_interval(mins => $2)`,
            [account.id, PASSWORD_HELP_REPEAT_MINUTES],
          );
          if (recent.rows[0]) return;
          await tx.query('insert into password_help_requests (community_id, user_id) values ($1, $2)', [
            communityId,
            account.id,
          ]);
          await writeAudit(tx, {
            actorUserId: null,
            communityId,
            action: 'account.password_help',
            entity: 'user',
            entityId: account.id,
          });
        });
      }
    }
    return { message: PASSWORD_HELP_SENT };
  }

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

  /** Quién es, sus roles y cómo está su doble factor. */
  @WithoutSecondFactor()
  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    const left = await this.db.query<{ n: number }>(
      'select count(*)::int as n from recovery_codes where user_id = $1 and used_at is null',
      [user.id],
    );
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      assignments: user.assignments,
      secondFactor: {
        required: needsSecondFactor(user.assignments),
        enabled: user.secondFactorEnabledAt !== null,
        enabledAt: user.secondFactorEnabledAt?.toISOString() ?? null,
        recoveryCodesLeft: left.rows[0].n,
      },
    };
  }
}
