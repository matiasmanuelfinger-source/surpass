import type { LinkKind, LotStatus, MovementCategory, Role } from './types';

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

export const CATEGORY_LABEL: Record<MovementCategory, string> = {
  resident: 'Residente',
  employee: 'Empleado',
  provider: 'Proveedor',
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
};

/** El puesto trabaja con la hora de Argentina, la mire quien la mire. */
const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const timeFormat = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TIME_ZONE });
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE });

/** Hora de un movimiento: 14:05. */
export const formatTime = (iso: string) => timeFormat.format(new Date(iso));
/** Día de un instante, como AAAA-MM-DD en hora de Argentina. */
export const dayOf = (date: Date | string) => dayFormat.format(new Date(date));

/** 95 minutos se leen "1 h 35 min". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** 27123456 se lee 27.123.456. Lo que no es un número queda como está. */
export function formatDocument(value: string | null): string {
  if (!value) return '';
  return /^\d{7,8}$/.test(value) ? value.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : value;
}

/** Secciones del panel y qué acciones las habilitan. */
export const can = {
  readRegistry: (actions: string[]) =>
    ['registry.manage', 'movements.view_all', 'movements.register'].some((a) => actions.includes(a)),
  writeRegistry: (actions: string[]) => actions.includes('registry.manage'),
  manageUsers: (actions: string[]) => actions.includes('users.manage') || actions.includes('users.manage_guards'),
  configure: (actions: string[]) => actions.includes('community.configure'),
  guardPost: (actions: string[]) => actions.includes('movements.register'),
  viewMovements: (actions: string[]) =>
    actions.includes('movements.view_shift') || actions.includes('movements.view_all'),
  viewAllMovements: (actions: string[]) => actions.includes('movements.view_all'),
  correctMovements: (actions: string[]) => actions.includes('movements.correct'),
  overrideRejection: (actions: string[]) => actions.includes('rejection.override'),
};

/** Primera sección que este usuario puede abrir en un barrio, o null si ninguna. */
export function homeSection(actions: string[]): 'guardia' | 'padron' | 'movimientos' | 'usuarios' | 'accesos' | null {
  if (can.guardPost(actions)) return 'guardia';
  if (can.readRegistry(actions)) return 'padron';
  if (can.viewMovements(actions)) return 'movimientos';
  if (can.manageUsers(actions)) return 'usuarios';
  if (can.configure(actions)) return 'accesos';
  return null;
}
