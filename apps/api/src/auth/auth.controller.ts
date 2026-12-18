import { Body, Controller, Get, HttpCode, Inject, Post, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../common/http';
import { APP_CONFIG, AppConfig } from '../config';
import { AuthUser, CurrentUser, Public } from './current-user';
import { hashPassword, verifyPassword } from './password';
import { signAccessToken } from './tokens';
import { UsersRepository } from './users.repository';

const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });

@Controller()
export class AuthController {
  /** Hash de relleno: se verifica contra él cuando el correo no existe, para que ese caso tarde lo mismo. */
  private readonly dummyHash = hashPassword('relleno-para-igualar-tiempos');

  constructor(
    private readonly users: UsersRepository,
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

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }
}
