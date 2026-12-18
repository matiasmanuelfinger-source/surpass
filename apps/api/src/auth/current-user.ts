import { ExecutionContext, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Assignment } from '../authz/permissions';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  assignments: Assignment[];
}

export const IS_PUBLIC = 'isPublic';
/** Marca una ruta que no pide token (ingreso, estado del servicio). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
