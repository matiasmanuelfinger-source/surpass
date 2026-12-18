import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { APP_CONFIG, AppConfig } from '../config';
import { Database } from '../db/database';
import { IS_PUBLIC } from './current-user';
import { isRevoked } from './sessions';
import { verifyAccessToken } from './tokens';
import { UsersRepository } from './users.repository';

/**
 * Exige un token válido en toda ruta que no esté marcada como pública.
 * El usuario y sus roles se leen de la base en cada pedido: desactivar a alguien o quitarle
 * un rol tiene efecto inmediato, sin esperar a que venza su token. Lo mismo al salir: la sesión
 * cerrada deja de servir en el acto, y las abiertas antes de un cambio de contraseña también.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersRepository,
    private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    const session = token ? verifyAccessToken(token, this.config.jwtSecret) : null;
    const open = session !== null && !(await isRevoked(this.db, session.tokenId));
    const user = open ? await this.users.findActiveWithAssignments(session.userId, session.version) : null;
    if (!user) throw new UnauthorizedException('Sesión inválida o vencida');
    req.user = user;
    req.session = session;
    return true;
  }
}
