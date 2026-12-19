import { ExecutionContext, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Assignment } from '../authz/permissions';
import { Session } from './tokens';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  assignments: Assignment[];
  /** Desde cuándo tiene activado el doble factor, o null. */
  secondFactorEnabledAt: Date | null;
}

export const IS_PUBLIC = 'isPublic';
/** Marca una ruta que no pide token (ingreso, estado del servicio). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** La sesión con la que llegó el pedido. Sirve para cerrarla al salir. */
export const CurrentSession = createParamDecorator((_data: unknown, ctx: ExecutionContext): Session => {
  return ctx.switchToHttp().getRequest().session;
});

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
