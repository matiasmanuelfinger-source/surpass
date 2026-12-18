export type Role =
  | 'super_admin'
  | 'platform_support'
  | 'org_admin'
  | 'community_admin'
  | 'community_staff'
  | 'maintenance'
  | 'security_chief'
  | 'shift_supervisor'
  | 'guard'
  | 'patrol_guard'
  | 'owner'
  | 'cohabitant'
  | 'tenant';

export interface Me {
  id: string;
  email: string;
  fullName: string;
  assignments: { role: Role; scope: string; organizationId: string | null; communityId: string | null }[];
}

export interface Community {
  id: string;
  name: string;
  kind: 'barrio' | 'country' | 'club';
  organizationId: string | null;
  actions: string[];
}

export type LotStatus = 'occupied' | 'vacant' | 'under_construction';
export type LinkKind = 'owner' | 'cohabitant' | 'tenant' | 'employee' | 'provider';

export interface Lot {
  id: string;
  code: string;
  block: string | null;
  status: LotStatus;
  notes: string | null;
}
export interface LotListItem extends Lot {
  residentCount: number;
}
export interface Resident {
  linkId: string;
  personId: string;
  fullName: string;
  documentNumber: string | null;
  kind: LinkKind;
  validFrom: string | null;
  validUntil: string | null;
}
export interface Vehicle {
  id: string;
  plate: string;
  brand: string | null;
  model: string | null;
  color: string | null;
}
export interface Pet {
  id: string;
  name: string;
  species: string | null;
  notes: string | null;
}
export interface LotDetail extends Lot {
  residents: Resident[];
  vehicles: Vehicle[];
  pets: Pet[];
}
export interface Person {
  id: string;
  fullName: string;
  documentNumber: string | null;
  birthDate: string | null;
  phone: string | null;
  email: string | null;
  lots: { lotId: string; code: string; kind: LinkKind }[];
}

export interface Member {
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  activated: boolean;
}
export interface Gate {
  id: string;
  name: string;
}
export interface GuardPost {
  id: string;
  name: string;
  gateId: string;
}

export interface Tally {
  created: number;
  existing: number;
}
export interface ImportResult {
  dryRun: boolean;
  lots: Tally;
  persons: Tally;
  links: Tally;
  vehicles: Tally;
  warnings: { row: number; message: string }[];
  ignoredColumns: string[];
}
