/**
 * Roles, ámbitos y permisos de fábrica de la fase 1.
 *
 * Un usuario tiene asignaciones: un rol dentro de un ámbito (toda la plataforma, una organización
 * o un barrio). `can` responde si alguna de sus asignaciones le da una acción sobre un barrio.
 */

export const ROLES = [
  'super_admin',
  'platform_support',
  'org_admin',
  'community_admin',
  'community_staff',
  'maintenance',
  'security_chief',
  'shift_supervisor',
  'guard',
  'patrol_guard',
  'owner',
  'cohabitant',
  'tenant',
] as const;
export type Role = (typeof ROLES)[number];

export type Scope = 'platform' | 'organization' | 'community';

export const ACTIONS = [
  'platform.manage',
  'community.configure',
  'registry.manage',
  'users.manage',
  'users.manage_guards',
  'movements.register',
  'movements.correct',
  'rejection.override',
  'movements.view_all',
  'movements.view_shift',
  'movements.view_own_lot',
  'invitations.create',
  'authorizations.create_permanent',
  'household.manage',
  'blocklist.manage',
  'works.manage',
  'works.view_own_lot',
  'events.view_all',
  'invitations.view_all',
  'invitations.manage',
  'devices.manage',
  'devices.view',
  'tags.manage',
  'faces.upload_own',
  'sectors.manage',
  'sectors.block',
  'guard_queries.respond',
  'emergencies.raise',
  'emergencies.respond',
  'emergencies.view_all',
  'announcements.publish',
  'documents.manage',
  'documents.view',
  'logbook.write',
  'parcels.receive',
  'parcels.view_all',
  'parcels.view_own_lot',
  'amenities.manage',
  'amenities.book',
  'requests.create',
  'requests.manage',
  'patrols.manage',
  'patrols.walk',
  'patrols.view_all',
  'attendance.manage',
  'infractions.report',
  'infractions.manage',
  'infractions.view_all',
  'infractions.view_own_lot',
  'polls.manage',
  'polls.vote',
  'fees.manage',
  'fees.view_own_lot',
  'audit.view',
  'audit.view_security',
] as const;
export type Action = (typeof ACTIONS)[number];

export interface Assignment {
  role: Role;
  scope: Scope;
  organizationId: string | null;
  communityId: string | null;
}

/** Barrio sobre el que se quiere actuar, con la organización a la que pertenece (si tiene). */
export interface Target {
  communityId: string;
  organizationId: string | null;
}

const SCOPE_OF_ROLE: Record<Role, Scope> = {
  super_admin: 'platform',
  platform_support: 'platform',
  org_admin: 'organization',
  community_admin: 'community',
  community_staff: 'community',
  maintenance: 'community',
  security_chief: 'community',
  shift_supervisor: 'community',
  guard: 'community',
  patrol_guard: 'community',
  owner: 'community',
  cohabitant: 'community',
  tenant: 'community',
};

const RESIDENT: Action[] = [
  'movements.view_own_lot',
  'invitations.create',
  'guard_queries.respond',
  'emergencies.raise',
  'parcels.view_own_lot',
  'amenities.book',
  'requests.create',
  'infractions.view_own_lot',
  'polls.vote',
  'fees.view_own_lot',
  'works.view_own_lot',
  'faces.upload_own',
  'documents.view',
];
const GUARD_DUTY: Action[] = [
  'movements.register',
  'movements.view_shift',
  'logbook.write',
  'emergencies.respond',
  'parcels.receive',
  'infractions.report',
  'documents.view',
];
const SUPERVISION: Action[] = [...GUARD_DUTY, 'patrols.walk', 'movements.correct', 'rejection.override', 'patrols.view_all'];

const GRANTS: Record<Role, readonly Action[]> = {
  super_admin: [
    'platform.manage',
    'community.configure',
    'registry.manage',
    'users.manage',
    'users.manage_guards',
    'events.view_all',
    'invitations.view_all',
    'invitations.manage',
    'movements.view_all',
    'blocklist.manage',
    'works.manage',
    'devices.manage',
    'devices.view',
    'tags.manage',
    'sectors.manage',
    'sectors.block',
    'requests.manage',
    'amenities.manage',
    'parcels.view_all',
    'emergencies.view_all',
    'patrols.manage',
    'patrols.view_all',
    'attendance.manage',
    'infractions.report',
    'infractions.manage',
    'infractions.view_all',
    'polls.manage',
    'fees.manage',
    'audit.view',
    'audit.view_security',
    'documents.manage',
    'documents.view',
  ],
  // Soporte no tiene acciones propias todavía.
  platform_support: [],
  org_admin: [
    'community.configure',
    'registry.manage',
    'users.manage',
    'users.manage_guards',
    'events.view_all',
    'invitations.view_all',
    'invitations.manage',
    'movements.view_all',
    'announcements.publish',
    'blocklist.manage',
    'works.manage',
    'devices.view',
    'tags.manage',
    'sectors.manage',
    'sectors.block',
    'requests.manage',
    'amenities.manage',
    'parcels.view_all',
    'emergencies.view_all',
    'patrols.manage',
    'patrols.view_all',
    'attendance.manage',
    'infractions.report',
    'infractions.manage',
    'infractions.view_all',
    'polls.manage',
    'fees.manage',
    'audit.view',
    'audit.view_security',
    'documents.manage',
    'documents.view',
  ],
  community_admin: [
    'patrols.manage',
    'patrols.view_all',
    'attendance.manage',
    'infractions.report',
    'infractions.manage',
    'infractions.view_all',
    'polls.manage',
    'fees.manage',
    'community.configure',
    'registry.manage',
    'users.manage',
    'users.manage_guards',
    'events.view_all',
    'invitations.view_all',
    'invitations.manage',
    'movements.view_all',
    'household.manage',
    'announcements.publish',
    'blocklist.manage',
    'works.manage',
    'devices.view',
    'tags.manage',
    'sectors.manage',
    'sectors.block',
    'requests.manage',
    'amenities.manage',
    'parcels.view_all',
    'emergencies.view_all',
    'audit.view',
    'audit.view_security',
    'documents.manage',
    'documents.view',
  ],
  community_staff: [
    'registry.manage',
    'events.view_all',
    'invitations.view_all',
    'movements.view_all',
    'household.manage',
    'announcements.publish',
    'works.manage',
    'parcels.view_all',
    'amenities.manage',
    'requests.manage',
    'infractions.report',
    'infractions.view_all',
    'polls.manage',
    'fees.manage',
    'documents.manage',
    'documents.view',
  ],
  // La intendencia atiende los pedidos y reclamos de los vecinos.
  maintenance: ['requests.manage', 'documents.view'],
  security_chief: [
    'events.view_all',
    'invitations.view_all',
    'invitations.manage',
    ...SUPERVISION,
    'users.manage_guards',
    'movements.view_all',
    'blocklist.manage',
    'parcels.view_all',
    'emergencies.view_all',
    'patrols.manage',
    'attendance.manage',
    'infractions.view_all',
    'audit.view_security',
    'devices.view',
    'sectors.block',
  ],
  shift_supervisor: SUPERVISION,
  guard: [...GUARD_DUTY, 'patrols.walk'],
  // El rondín recorre los puntos de control del barrio y labra actas de lo que ve.
  patrol_guard: ['patrols.walk', 'infractions.report', 'documents.view'],
  owner: [...RESIDENT, 'authorizations.create_permanent', 'household.manage'],
  // Crea permanentes solo si el propietario lo habilita (la API lo mira en su vínculo).
  cohabitant: [...RESIDENT, 'authorizations.create_permanent'],
  // El inquilino arma el grupo familiar de la UF mientras dura su contrato.
  tenant: [...RESIDENT, 'household.manage'],
};

/** Roles que deben ingresar con doble factor (decisión de matt): los que administran. */
const SECOND_FACTOR_ROLES: readonly Role[] = ['super_admin', 'org_admin', 'community_admin'];

/** ¿Esta persona tiene que ingresar con doble factor? Alcanza con uno de sus roles. */
export function needsSecondFactor(assignments: readonly Assignment[]): boolean {
  return assignments.some((a) => SECOND_FACTOR_ROLES.includes(a.role));
}

export function scopeOfRole(role: Role): Scope {
  return SCOPE_OF_ROLE[role];
}

function covers(assignment: Assignment, target: Target | undefined): boolean {
  if (assignment.scope !== SCOPE_OF_ROLE[assignment.role]) return false;
  switch (assignment.scope) {
    case 'platform':
      return true;
    case 'organization':
      return target !== undefined && target.organizationId !== null && target.organizationId === assignment.organizationId;
    case 'community':
      return target !== undefined && target.communityId === assignment.communityId;
  }
}

/**
 * ¿Alguna asignación da `action` sobre `target`?
 * `platform.manage` es la única acción que no necesita barrio de destino.
 */
export function can(assignments: readonly Assignment[], action: Action, target?: Target): boolean {
  if (action !== 'platform.manage' && target === undefined) return false;
  return assignments.some((a) => GRANTS[a.role].includes(action) && covers(a, target));
}
