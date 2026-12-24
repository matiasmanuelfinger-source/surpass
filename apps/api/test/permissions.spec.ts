import {
  ACTIONS,
  Action,
  Assignment,
  ROLES,
  Role,
  adjustableActions,
  adjustmentsOf,
  communityRolesWith,
  can,
  needsSecondFactor,
  scopeOfRole,
} from '../src/authz/permissions';

const ORG_X = '11111111-1111-1111-1111-111111111111';
const ORG_Y = '22222222-2222-2222-2222-222222222222';
const BARRIO_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; // pertenece a ORG_X
const BARRIO_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; // pertenece a ORG_Y
const BARRIO_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc'; // independiente

const targetA = { communityId: BARRIO_A, organizationId: ORG_X };
const targetB = { communityId: BARRIO_B, organizationId: ORG_Y };
const targetC = { communityId: BARRIO_C, organizationId: null };

/** Asignación del rol en su ámbito natural, apuntando al barrio A o a su organización. */
function assignmentInA(role: Role): Assignment {
  const scope = scopeOfRole(role);
  return {
    role,
    scope,
    organizationId: scope === 'organization' ? ORG_X : null,
    communityId: scope === 'community' ? BARRIO_A : null,
  };
}

/**
 * Matriz de permisos de fábrica de la fase 1, tal como figura en la especificación.
 * Cada acción lista los roles que la tienen; cualquier otro rol no la tiene.
 */
const MATRIX: Record<Action, Role[]> = {
  'platform.manage': ['super_admin'],
  'community.configure': ['super_admin', 'org_admin', 'community_admin'],
  'registry.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff'],
  'users.manage': ['super_admin', 'org_admin', 'community_admin'],
  'users.manage_guards': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'movements.register': ['security_chief', 'shift_supervisor', 'guard'],
  'movements.correct': ['security_chief', 'shift_supervisor'],
  'rejection.override': ['security_chief', 'shift_supervisor'],
  'movements.view_all': ['super_admin', 'org_admin', 'community_admin', 'community_staff', 'security_chief'],
  'movements.view_shift': ['security_chief', 'shift_supervisor', 'guard'],
  'movements.view_own_lot': ['owner', 'cohabitant', 'tenant'],
  'invitations.create': ['owner', 'cohabitant', 'tenant'],
  'authorizations.create_permanent': ['owner', 'cohabitant'],
  'household.manage': ['community_admin', 'community_staff', 'owner', 'tenant'],
  'blocklist.manage': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'works.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff'],
  'works.view_own_lot': ['owner', 'cohabitant', 'tenant'],
  'events.view_all': ['super_admin', 'org_admin', 'community_admin', 'community_staff', 'security_chief'],
  // Las invitaciones y autorizaciones de todo el barrio: las ve la administración, su personal y el
  // jefe de seguridad; las anula con motivo y les pone hora propia de toque de queda la
  // administración y el jefe de seguridad.
  'invitations.view_all': ['super_admin', 'org_admin', 'community_admin', 'community_staff', 'security_chief'],
  'invitations.manage': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  // Dar de alta y configurar equipos es tarea de soporte (decisión de Matías). La administración
  // los ve y asigna los TAG, que es del día a día.
  'devices.manage': ['super_admin'],
  'devices.view': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'tags.manage': ['super_admin', 'org_admin', 'community_admin'],
  // Cada vecino carga su propia foto para los faciales desde el portal, la primera vez.
  'faces.upload_own': ['owner', 'cohabitant', 'tenant'],
  // Sectores internos (gimnasio, sauna, playroom): los arma la administración; bloquear a alguien de
  // un sector lo hacen también el jefe de seguridad, como con la lista de bloqueo.
  'sectors.manage': ['super_admin', 'org_admin', 'community_admin'],
  'sectors.block': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'guard_queries.respond': ['owner', 'cohabitant', 'tenant'],
  'emergencies.raise': ['owner', 'cohabitant', 'tenant'],
  'emergencies.respond': ['security_chief', 'shift_supervisor', 'guard'],
  'emergencies.view_all': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'announcements.publish': ['org_admin', 'community_admin', 'community_staff'],
  // Documentos del barrio (reglamento, formularios, actas): los carga la administración y los lee
  // cualquiera del barrio; cada documento dice si es para vecinos, para el personal o para todos.
  'documents.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff'],
  'documents.view': [
    'super_admin',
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
  ],
  'logbook.write': ['security_chief', 'shift_supervisor', 'guard'],
  'parcels.receive': ['security_chief', 'shift_supervisor', 'guard'],
  'parcels.view_all': ['super_admin', 'org_admin', 'community_admin', 'community_staff', 'security_chief'],
  'parcels.view_own_lot': ['owner', 'cohabitant', 'tenant'],
  'amenities.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff'],
  'amenities.book': ['owner', 'cohabitant', 'tenant'],
  'requests.create': ['owner', 'cohabitant', 'tenant'],
  'requests.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff', 'maintenance'],
  'patrols.manage': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'patrols.walk': ['security_chief', 'shift_supervisor', 'guard', 'patrol_guard'],
  'patrols.view_all': ['super_admin', 'org_admin', 'community_admin', 'security_chief', 'shift_supervisor'],
  'attendance.manage': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
  'infractions.report': [
    'super_admin',
    'org_admin',
    'community_admin',
    'community_staff',
    'security_chief',
    'shift_supervisor',
    'guard',
    'patrol_guard',
  ],
  'infractions.manage': ['super_admin', 'org_admin', 'community_admin'],
  'infractions.view_all': ['super_admin', 'org_admin', 'community_admin', 'community_staff', 'security_chief'],
  'infractions.view_own_lot': ['owner', 'cohabitant', 'tenant'],
  'polls.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff'],
  'polls.vote': ['owner', 'cohabitant', 'tenant'],
  'fees.manage': ['super_admin', 'org_admin', 'community_admin', 'community_staff'],
  'fees.view_own_lot': ['owner', 'cohabitant', 'tenant'],
  'audit.view': ['super_admin', 'org_admin', 'community_admin'],
  'audit.view_security': ['super_admin', 'org_admin', 'community_admin', 'security_chief'],
};

describe('matriz de permisos por rol', () => {
  test('la matriz de la prueba cubre todas las acciones definidas', () => {
    expect(Object.keys(MATRIX).sort()).toEqual([...ACTIONS].sort());
  });

  describe.each(ACTIONS.map((a) => [a] as const))('%s', (action) => {
    test.each(ROLES.map((r) => [r] as const))('%s', (role) => {
      const expected = MATRIX[action].includes(role);
      const target = action === 'platform.manage' ? undefined : targetA;
      expect(can([assignmentInA(role)], action, target)).toBe(expected);
    });
  });
});

describe('alcance de los roles', () => {
  test('un administrador de barrio no tiene permisos en otro barrio', () => {
    const admin = [assignmentInA('community_admin')];
    expect(can(admin, 'community.configure', targetA)).toBe(true);
    expect(can(admin, 'community.configure', targetB)).toBe(false);
    expect(can(admin, 'community.configure', targetC)).toBe(false);
  });

  test('un admin de organización alcanza solo a los barrios de su organización', () => {
    const orgAdmin = [assignmentInA('org_admin')];
    expect(can(orgAdmin, 'users.manage', targetA)).toBe(true);
    expect(can(orgAdmin, 'users.manage', targetB)).toBe(false);
    expect(can(orgAdmin, 'users.manage', targetC)).toBe(false);
  });

  test('el super admin alcanza a cualquier barrio', () => {
    const superAdmin = [assignmentInA('super_admin')];
    expect(can(superAdmin, 'community.configure', targetA)).toBe(true);
    expect(can(superAdmin, 'community.configure', targetB)).toBe(true);
    expect(can(superAdmin, 'community.configure', targetC)).toBe(true);
  });

  test('una acción de barrio sin barrio de destino se niega', () => {
    expect(can([assignmentInA('community_admin')], 'community.configure')).toBe(false);
  });

  test('sin asignaciones no hay permisos', () => {
    expect(can([], 'platform.manage')).toBe(false);
    expect(can([], 'invitations.create', targetA)).toBe(false);
  });

  test('los permisos de varios roles se suman, cada uno en su ámbito', () => {
    const guardInAOwnerInC: Assignment[] = [
      assignmentInA('guard'),
      { role: 'owner', scope: 'community', organizationId: null, communityId: BARRIO_C },
    ];
    expect(can(guardInAOwnerInC, 'movements.register', targetA)).toBe(true);
    expect(can(guardInAOwnerInC, 'invitations.create', targetA)).toBe(false);
    expect(can(guardInAOwnerInC, 'invitations.create', targetC)).toBe(true);
    expect(can(guardInAOwnerInC, 'movements.register', targetC)).toBe(false);
  });

  test('una asignación en un ámbito que no corresponde al rol no otorga nada', () => {
    const guardAtPlatform: Assignment[] = [
      { role: 'guard', scope: 'platform', organizationId: null, communityId: null },
    ];
    expect(can(guardAtPlatform, 'movements.register', targetA)).toBe(false);
  });

  test('cada rol tiene un único ámbito válido', () => {
    expect(scopeOfRole('super_admin')).toBe('platform');
    expect(scopeOfRole('platform_support')).toBe('platform');
    expect(scopeOfRole('org_admin')).toBe('organization');
    expect(scopeOfRole('guard')).toBe('community');
    expect(scopeOfRole('owner')).toBe('community');
  });
});

describe('doble factor obligatorio', () => {
  // Decisión de matt: lo exigen el super admin y los administradores de organización y de barrio.
  const REQUIRED: Role[] = ['super_admin', 'org_admin', 'community_admin'];
  const only = (role: Role): Assignment[] => [
    { role, scope: scopeOfRole(role), organizationId: null, communityId: null },
  ];

  test.each(ROLES.map((r) => [r] as const))('%s', (role) => {
    expect(needsSecondFactor(only(role))).toBe(REQUIRED.includes(role));
  });

  test('alcanza con uno de esos roles entre varios', () => {
    expect(needsSecondFactor([...only('guard'), ...only('community_admin')])).toBe(true);
  });

  test('sin roles no se exige', () => {
    expect(needsSecondFactor([])).toBe(false);
  });
});

/**
 * Cada barrio puede ajustar lo que hace su personal y su guardia: sacarle a un rol una acción de
 * fábrica o darle una de su mismo grupo. Lo que administra el barrio no se ajusta nunca, ni los
 * roles de la administración ni los de los vecinos.
 */
describe('permisos ajustados por barrio', () => {
  const guardIn = (communityId: string): Assignment => ({ role: 'guard', scope: 'community', organizationId: null, communityId });
  const withAdjustments = (raw: unknown) => ({ ...targetA, adjustments: adjustmentsOf(raw) });

  test('sacarle una acción a un rol rige solo en ese barrio y solo para ese rol', () => {
    const target = withAdjustments({ guard: { revoked: ['parcels.receive'] } });
    expect(can([guardIn(BARRIO_A)], 'parcels.receive', target)).toBe(false);
    expect(can([guardIn(BARRIO_A)], 'movements.register', target)).toBe(true);
    expect(can([assignmentInA('shift_supervisor')], 'parcels.receive', target)).toBe(true);
    expect(can([guardIn(BARRIO_B)], 'parcels.receive', targetB)).toBe(true);
  });

  test('darle a un rol una acción de su grupo', () => {
    const target = withAdjustments({ guard: { granted: ['blocklist.manage'] } });
    expect(can([guardIn(BARRIO_A)], 'blocklist.manage', target)).toBe(true);
    expect(can([guardIn(BARRIO_A)], 'blocklist.manage', targetA)).toBe(false);
  });

  test('qué roles del barrio tienen una acción, con los ajustes: así salen los avisos y las listas', () => {
    expect(communityRolesWith('requests.manage', {})).toEqual(['community_admin', 'community_staff', 'maintenance']);
    const adjusted = adjustmentsOf({ community_staff: { revoked: ['requests.manage'] }, guard: { granted: ['attendance.manage'] } });
    expect(communityRolesWith('requests.manage', adjusted)).toEqual(['community_admin', 'maintenance']);
    expect(communityRolesWith('attendance.manage', adjusted)).toEqual(['community_admin', 'security_chief', 'guard']);
  });

  test('lo que administra el barrio no se da ni se saca', () => {
    const target = withAdjustments({
      guard: { granted: ['community.configure', 'users.manage', 'audit.view', 'fees.manage'] },
      community_admin: { revoked: ['registry.manage'] },
      owner: { revoked: ['invitations.create'] },
      security_chief: { revoked: ['users.manage_guards'] },
    });
    expect(can([guardIn(BARRIO_A)], 'community.configure', target)).toBe(false);
    expect(can([guardIn(BARRIO_A)], 'users.manage', target)).toBe(false);
    expect(can([guardIn(BARRIO_A)], 'audit.view', target)).toBe(false);
    // Una acción de la administración no pasa a la guardia.
    expect(can([guardIn(BARRIO_A)], 'fees.manage', target)).toBe(false);
    expect(can([assignmentInA('community_admin')], 'registry.manage', target)).toBe(true);
    expect(can([assignmentInA('owner')], 'invitations.create', target)).toBe(true);
    expect(can([assignmentInA('security_chief')], 'users.manage_guards', target)).toBe(true);
  });

  test('a la administración de la organización no le toca', () => {
    const target = withAdjustments({ community_staff: { revoked: ['registry.manage'] } });
    expect(can([assignmentInA('org_admin')], 'registry.manage', target)).toBe(true);
    expect(can([assignmentInA('community_staff')], 'registry.manage', target)).toBe(false);
  });

  test('un ajuste mal guardado no da nada', () => {
    expect(adjustmentsOf('cualquier cosa')).toEqual({});
    expect(adjustmentsOf({ guard: { granted: ['no.existe', 42] } })).toEqual({ guard: { granted: [], revoked: [] } });
  });

  test('qué se puede ajustar de cada rol', () => {
    expect(adjustableActions('community_admin')).toEqual([]);
    expect(adjustableActions('owner')).toEqual([]);
    expect(adjustableActions('guard')).toEqual(expect.arrayContaining(['parcels.receive', 'blocklist.manage']));
    expect(adjustableActions('guard')).not.toContain('fees.manage');
    expect(adjustableActions('community_staff')).toEqual(expect.arrayContaining(['fees.manage', 'registry.manage']));
    expect(adjustableActions('community_staff')).not.toContain('movements.register');
    for (const role of ROLES) {
      for (const action of ['platform.manage', 'community.configure', 'users.manage', 'users.manage_guards', 'devices.manage', 'audit.view'] as Action[]) {
        expect(adjustableActions(role)).not.toContain(action);
      }
    }
  });
});
