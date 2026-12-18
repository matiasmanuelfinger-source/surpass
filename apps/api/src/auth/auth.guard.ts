import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { APP_CONFIG, AppConfig } from '../config';
import { IS_PUBLIC } from './current-user';
import { verifyAccessToken } from './tokens';
import { UsersRepository } from './users.repository';

/**
 * Exige un token válido en toda ruta que no esté marcada como pública.
 * El usuario y sus roles se leen de la base en cada pedido: desactivar a alguien o quitarle
 * un rol tiene efecto inmediato, sin esperar a que venza su token.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    const userId = token ? verifyAccessToken(token, this.config.jwtSecret) : null;
    const user = userId ? await this.users.findActiveWithAssignments(userId) : null;
    if (!user) throw new UnauthorizedException('Sesión inválida o vencida');
    req.user = user;
    return true;
  }
}
