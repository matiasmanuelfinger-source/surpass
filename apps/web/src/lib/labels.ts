import type { LinkKind, LotStatus, Role } from './types';

export const ROLE_LABEL: Record<Role, string> = {
  super_admin: 'Super administrador',
  platform_support: 'Soporte de SurPass',
  org_admin: 'Administrador de la organización',
  community_admin: 'Administrador del barrio',
  community_staff: 'Administrativo',
  maintenance: 'Intendencia',
  security_chief: 'Jefe de seguridad',
  shift_supervisor: 'Supervisor de turno',
  guard: 'Guardia',
  patrol_guard: 'Rondín',
  owner: 'Propietario',
  cohabitant: 'Conviviente',
  tenant: 'Inquilino',
};

/** Roles del personal que se dan de alta desde el panel. Los vecinos llegan con el portal de propietarios. */
export const STAFF_ROLES: Role[] = ['community_admin', 'community_staff', 'maintenance', 'security_chief'];
export const GUARD_ROLES: Role[] = ['shift_supervisor', 'guard', 'patrol_guard'];

export const KIND_LABEL: Record<LinkKind, string> = {
  owner: 'Propietario',
  cohabitant: 'Conviviente',
  tenant: 'Inquilino',
  employee: 'Empleado',
  provider: 'Proveedor',
};

export const STATUS_LABEL: Record<LotStatus, string> = {
  occupied: 'Ocupado',
  vacant: 'Desocupado',
  under_construction: 'En obra',
};

export const COMMUNITY_KIND_LABEL = { barrio: 'Barrio', country: 'Country', club: 'Club' } as const;

/** 2027-02-28 se muestra como 28/02/2027. */
export function formatDate(iso: string | null): string {
  if (!iso) return '';
  const [year, month, day] = iso.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

/** Secciones del panel y qué acciones las habilitan. */
export const can = {
  readRegistry: (actions: string[]) =>
    ['registry.manage', 'movements.view_all', 'movements.register'].some((a) => actions.includes(a)),
  writeRegistry: (actions: string[]) => actions.includes('registry.manage'),
  manageUsers: (actions: string[]) => actions.includes('users.manage') || actions.includes('users.manage_guards'),
  configure: (actions: string[]) => actions.includes('community.configure'),
};

/** Primera sección que este usuario puede abrir en un barrio, o null si ninguna. */
export function homeSection(actions: string[]): 'padron' | 'usuarios' | 'accesos' | null {
  if (can.readRegistry(actions)) return 'padron';
  if (can.manageUsers(actions)) return 'usuarios';
  if (can.configure(actions)) return 'accesos';
  return null;
}
