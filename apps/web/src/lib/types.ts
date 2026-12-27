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
  secondFactor: { required: boolean; enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number };
}

export interface Community {
  id: string;
  name: string;
  kind: 'barrio' | 'country' | 'club';
  organizationId: string | null;
  actions: string[];
  /** Marca del barrio para pintar el panel; sin colores ni logo, el panel usa la de SurPass. */
  brand?: CommunityBrandColors;
}

export interface CommunityBrandColors {
  color: string | null;
  accent: string | null;
  logoVersion: number | null;
}

/** Datos del barrio que cambia la administración en Ajustes del barrio. */
export interface CommunityProfile {
  name: string;
  kind: 'barrio' | 'country' | 'club';
  address: string | null;
  guardPhone: string | null;
}

/** Marca del barrio como la ve quien la configura. */
export interface CommunityBrand {
  name: string;
  loginSlug: string | null;
  color: string | null;
  accent: string | null;
  logo: { version: number; width: number; height: number; uploadedAt: string; uploadedByName: string } | null;
}

/** Lo que necesita la pantalla de ingreso de un barrio, sin sesión. */
export interface PublicBrand {
  name: string;
  color: string | null;
  accent: string | null;
  logoVersion: number | null;
}

export type LotStatus = 'occupied' | 'vacant' | 'under_construction';
export type LinkKind = 'owner' | 'cohabitant' | 'tenant' | 'employee' | 'provider';

export interface Lot {
  id: string;
  code: string;
  block: string | null;
  status: LotStatus;
  notes: string | null;
  /** Hora propia de toque de queda para las visitas de la UF (HH:MM), si tiene. */
  curfewTime: string | null;
  /** Superficie en m², si se cargó. Sirve para votar por superficie. */
  areaM2: number | null;
  /** Null mientras la UF está en uso. Dada de baja no se le carga nada nuevo. */
  retiredAt: string | null;
  retiredReason: string | null;
  /** Si se unió a otra UF: queda dada de baja y apunta a la que la absorbió. */
  mergedInto: string | null;
  mergedIntoCode: string | null;
}
export interface LotListItem extends Lot {
  residentCount: number;
  /** Titular de hoy: el inquilino si la UF está alquilada, si no el propietario. */
  holder: { fullName: string; phone: string | null } | null;
}
export interface Resident {
  linkId: string;
  personId: string;
  fullName: string;
  documentNumber: string | null;
  kind: LinkKind;
  validFrom: string | null;
  validUntil: string | null;
  email: string | null;
  phone: string | null;
  /** Hora propia de toque de queda (HH:MM), si tiene. */
  curfewTime: string | null;
  /** Si el vínculo rige hoy: sus fechas, las de su titular y, del lado del propietario, que la UF no esté alquilada. */
  current: boolean;
  /** Titular que lo sumó a su grupo familiar desde el portal. */
  householdOf: string | null;
  /** Vínculo del titular de cuyo grupo forma parte. */
  householdLinkId: string | null;
  /** Portal del propietario: si este vínculo le permite tenerlo y cómo está su cuenta. */
  portal: { eligible: boolean; state: 'none' | 'pending' | 'active'; userId: string | null };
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
  /** Hora propia de toque de queda (HH:MM), si tiene. */
  curfewTime: string | null;
  lots: { lotId: string; code: string; kind: LinkKind }[];
  /** Foto para los terminales faciales: hay una sola por persona. */
  photo?: { id: string; uploadedBy: string; uploadedAt: string } | null;
  /** En cuántos faciales en servicio está cargada la foto de hoy. */
  faceTerminals?: { loaded: number; total: number };
  /** Si esta ficha se unió a otra del padrón: a cuál. */
  mergedInto?: { id: string; fullName: string } | null;
  /** Ficha de terceros: tarea, empresa y CUIT. */
  trade?: Trade | null;
  company?: string | null;
  taxId?: string | null;
  papers?: PersonPapers;
  behavior?: PersonBehavior | null;
}

/** Tareas de un tercero del padrón; el nombre que se ve está en `TRADE_LABEL`. */
export type Trade = (typeof import('./labels'))['TRADES'][number];
export type Rating = 'good' | 'fair' | 'bad';
export type PaperKind = 'background_check' | 'driver_license' | 'monotributo';
/** El último papel de cada tipo: fecha del certificado de antecedentes y vencimiento de los demás. */
export interface PersonPapers {
  backgroundCheckOn: string | null;
  driverLicenseUntil: string | null;
  monotributoUntil: string | null;
}
/** Semáforo de hoy: la última nota de comportamiento y cuántas hay. */
export interface PersonBehavior {
  rating: Rating;
  note: string;
  at: string;
  authorName: string;
  count: number;
}
export interface PersonDocument {
  id: string;
  kind: PaperKind;
  issuedOn: string | null;
  validUntil: string | null;
  fileName: string | null;
  contentType: 'application/pdf' | 'image/jpeg';
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  state: 'valid' | 'expired';
}
export interface PersonNote {
  id: string;
  rating: Rating;
  note: string;
  authorName: string;
  createdAt: string;
}

export interface Member {
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  activated: boolean;
  secondFactor: boolean;
  /** Pidió desde el ingreso cambiar la contraseña y todavía no se le generó el enlace. */
  passwordHelpAt: string | null;
}
export interface Gate {
  id: string;
  name: string;
  /** Falso si el acceso está dado de baja. */
  active: boolean;
}
export interface GuardPost {
  id: string;
  name: string;
  gateId: string;
  /** Falso si el puesto está dado de baja: no se ofrece a la guardia. */
  active: boolean;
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

// ---- Puesto de guardia ----

export interface Shift {
  id: string;
  guardPostId: string;
  guardPostName: string;
  gateName: string;
  startedAt: string;
  endedAt: string | null;
}
export interface ShiftSummary {
  entries: number;
  exits: number;
  rejections: number;
  inside: number;
  /** Novedades que el turno dejó escritas en el libro, con la nota de traspaso. */
  logbookEntries: number;
}
export interface PostOption {
  id: string;
  name: string;
  gateName: string;
  onDuty: string[];
}

export type MovementCategory = 'resident' | 'employee' | 'provider' | 'visit' | 'delivery' | 'service';
export type VisitCategory = 'visit' | 'delivery' | 'service' | 'provider';

export interface Movement {
  id: string;
  originId: string;
  direction: 'entry' | 'exit';
  occurredAt: string;
  category: MovementCategory;
  method: 'manual' | 'dni_scan' | 'regularization' | 'qr';
  personId: string | null;
  fullName: string;
  documentNumber: string | null;
  lotId: string;
  lotCode: string;
  plate: string | null;
  /** Marca, modelo y color del vehículo con que llegó. Sin patente, llegó a pie. */
  vehicle: string | null;
  companions: number;
  notes: string | null;
  basis: 'registry' | 'consultation' | 'override' | 'authorization' | 'work' | 'event' | 'offline' | null;
  approvedBy: string | null;
  /** Por dónde respondió la UF cuando el ingreso fue con consulta. */
  approvalChannel: 'phone' | 'portal' | null;
  authorizationId: string | null;
  /** Residente que creó la invitación o la autorización con la que entró. */
  invitedBy: string | null;
  /** Lo que no coincidió con la invitación y queda para que lo mire el supervisor. */
  reviewFlags: ('document_mismatch' | 'plate_mismatch' | 'offline_unverified' | 'offline_blocked')[];
  /** Lo registró el puesto sin conexión y lo subió al volver. */
  recordedOffline: boolean;
  overrideReason: string | null;
  maxStayMinutes: number | null;
  curfewAt: string | null;
  entryId: string | null;
  guardName: string;
  guardPostName: string;
  gateName: string;
  hasPhoto: boolean;
  correction: { correctsMovementId: string; reason: string; by: string; at: string } | null;
  voided: boolean;
}
export interface Rejection {
  id: string;
  createdAt: string;
  lotId: string;
  lotCode: string;
  visitorName: string;
  visitorDocument: string | null;
  answeredBy: string;
  channel: 'phone' | 'portal';
  guardName: string;
  guardPostName: string;
}
/** Todas las veces que vino alguien (por documento) o un vehículo (por patente). */
export interface VisitHistory {
  documentNumber?: string;
  plate?: string;
  fullName: string | null;
  entries: number;
  firstAt: string | null;
  lastAt: string | null;
  rejections: number;
  lots: { lotId: string; lotCode: string; entries: number }[];
  plates: string[];
  movements: Movement[];
  rejected: Rejection[];
}
export interface MovementList {
  movements: Movement[];
  rejections: Rejection[];
  /** Cuántos movimientos hay en el período, aunque la lista traiga solo los últimos. */
  total: number;
}
export interface InsideEntry {
  entryId: string;
  fullName: string;
  documentNumber: string | null;
  category: MovementCategory;
  lotId: string;
  lotCode: string;
  plate: string | null;
  vehicle: string | null;
  /** Si llegó como acompañante en un vehículo, la patente del que manejaba. */
  ridesWithPlate: string | null;
  companions: number;
  since: string;
  minutesInside: number;
  maxStayMinutes: number | null;
  overdue: boolean;
  /** Toque de queda fijado al entrar, si tiene; `pastCurfew` dice si ya empezó. */
  curfewAt: string | null;
  pastCurfew: boolean;
  minutesPastCurfew: number | null;
  hasPhoto: boolean;
}

export interface LookupPerson {
  personId: string;
  fullName: string;
  documentNumber: string | null;
  /** Hora propia de toque de queda, si la administración le puso una. */
  curfewTime: string | null;
  /** Hasta cuándo tiene seguro o ART, según los archivos cargados; nulo sin ninguno. */
  insuranceUntil: string | null;
  /** `current`: el vínculo rige hoy. `resident`: además le permite entrar y salir como residente. */
  links: { lotId: string; lotCode: string; kind: LinkKind; current: boolean; resident: boolean }[];
  inside: { entryId: string; since: string; lotCode: string } | null;
  /** Ficha de terceros: lo que la guardia ve al llegar. */
  trade?: Trade | null;
  company?: string | null;
  papers?: PersonPapers;
  behavior?: PersonBehavior | null;
}
export type EmergencyKind = 'medical' | 'security' | 'fire' | 'other';
export type EmergencyOutcome = 'attended' | 'false_alarm' | 'cancelled';
/** Emergencia avisada desde el portal. El estado sale de quién la tomó y de cómo se cerró. */
export interface Emergency {
  id: string;
  lotId: string;
  lotCode: string;
  kind: EmergencyKind;
  note: string | null;
  raisedByName: string;
  raisedByPhone: string | null;
  createdAt: string;
  state: 'open' | 'attending' | 'closed';
  attendedByName: string | null;
  attendedAt: string | null;
  closedByName: string | null;
  closedAt: string | null;
  outcome: EmergencyOutcome | null;
  closingNotes: string | null;
  /** Al avisar: la UF ya tenía una abierta y se devolvió esa. */
  repeated?: boolean;
}

export type WorkerState = 'valid' | 'upcoming' | 'ended' | 'closed' | 'insurance_expired' | 'out_of_schedule';
/** Obrero de una obra, como lo ve el puesto al buscarlo. */
export interface LookupWorker {
  workerId: string;
  fullName: string;
  documentNumber: string;
  insuranceUntil: string;
  workId: string;
  lotId: string;
  lotCode: string;
  description: string;
  contractor: string;
  weekdays: number[];
  timeFrom: string;
  timeUntil: string;
  validUntil: string;
  state: WorkerState;
}
export type EventState = 'upcoming' | 'open' | 'ended' | 'cancelled';
export type EventGuestState = 'valid' | 'upcoming' | 'ended' | 'cancelled' | 'host_gone';
/** Invitado de la lista de un evento, con la hora en que llegó si ya entró. */
export interface EventGuest {
  id: string;
  fullName: string;
  documentNumber: string | null;
  arrivedAt: string | null;
}
/** Evento de una UF con su lista, como lo ven el residente y el puesto. */
export interface CommunityEvent {
  id: string;
  lotId: string;
  lotCode: string;
  title: string;
  /** Día y horas en hora de Argentina; si `timeUntil` es menor, termina al día siguiente. */
  date: string;
  timeFrom: string;
  timeUntil: string;
  startsAt: string;
  endsAt: string;
  notes: string | null;
  createdByName: string;
  cancelledAt: string | null;
  state: EventState;
  hostCurrent: boolean;
  /** Reserva de un espacio común donde se hace; sin ella, es en la UF. */
  bookingId: string | null;
  /** Nombre del espacio común reservado (el SUM, por ejemplo). */
  place: string | null;
  /** La administración canceló la reserva del espacio después de armado el evento. */
  bookingCancelled: boolean;
  guests: EventGuest[];
  /** Solo en el portal: si quien mira puede sumar, quitar o cancelar. */
  canManage?: boolean;
}
/** Reserva de un espacio común, como la ve el puesto el día que se usa. */
export interface GuardBooking {
  id: string;
  amenityName: string;
  lotCode: string;
  /** Horas en hora de Argentina. */
  from: string;
  until: string;
  startsAt: string;
  endsAt: string;
  bookedByName: string;
  note: string | null;
  state: 'upcoming' | 'in_use' | 'ended';
}
/** Eventos de todo el barrio en un período, para la administración y el jefe de seguridad. */
export interface CommunityEventList {
  from: string;
  to: string;
  events: CommunityEvent[];
}
/** Invitado de un evento del día, como lo ve el puesto al buscarlo. */
export interface LookupEventGuest {
  guestId: string;
  fullName: string;
  documentNumber: string | null;
  eventId: string;
  lotId: string;
  lotCode: string;
  title: string;
  notes: string | null;
  createdByName: string;
  date: string;
  timeFrom: string;
  timeUntil: string;
  state: EventGuestState;
  /** Espacio común donde es el evento; sin él, es en la UF. */
  place?: string | null;
}
/** Obra de una UF, como la ve la administración. */
/** Un seguro vencido o por vencer (con la anticipación del barrio), de un obrero o de alguien del padrón. */
export interface ExpiringInsurance {
  kind: 'worker' | 'person';
  id: string;
  workId: string | null;
  personId: string | null;
  fullName: string;
  lots: { id: string; code: string }[];
  workDescription: string | null;
  linkKinds: LinkKind[];
  untilDate: string;
  expired: boolean;
  daysLeft: number;
}

export interface Work {
  id: string;
  lotId: string;
  lotCode: string;
  description: string;
  contractor: string;
  managerName: string | null;
  managerPhone: string | null;
  validFrom: string;
  validUntil: string;
  weekdays: number[];
  timeFrom: string;
  timeUntil: string;
  createdByName: string;
  createdAt: string;
  closedAt: string | null;
  closeReason: string | null;
  state: 'upcoming' | 'active' | 'ended' | 'closed';
  workers: {
    id: string;
    fullName: string;
    documentNumber: string;
    insuranceUntil: string;
    state: WorkerState;
    /** Archivos de seguros cargados, vencidos y vigentes. */
    insuranceDocuments: number;
  }[];
}

/** Obra de su UF, como la ve el vecino en el portal: sin documentos del personal. */
export interface OwnWork {
  id: string;
  lotCode: string;
  description: string;
  contractor: string;
  managerName: string | null;
  managerPhone: string | null;
  validFrom: string;
  validUntil: string;
  weekdays: number[];
  timeFrom: string;
  timeUntil: string;
  state: Work['state'];
  closedAt: string | null;
  closeReason: string | null;
  workers: { fullName: string; insuranceUntil: string; state: WorkerState }[];
}

/** Bloqueo vigente, como lo ve el puesto. */
export interface GuardBlock {
  id: string;
  fullName: string;
  documentNumber: string | null;
  plate: string | null;
  reason: string;
  validUntil: string | null;
}
/** Bloqueo de la lista del barrio, como lo ve quien la administra. */
export interface Block extends GuardBlock {
  personId: string | null;
  createdByName: string;
  createdAt: string;
  state: 'active' | 'lifted' | 'expired';
  liftedByName: string | null;
  liftReason: string | null;
  liftedAt: string | null;
}
export interface LookupResult {
  scan: { fullName: string; documentNumber: string; birthDate: string | null } | null;
  /** El barrio no deja entrar a empleados y proveedores del padrón sin seguro al día. Falta al leer un QR. */
  insuranceRequired?: boolean;
  /** Bloqueos vigentes que coinciden con lo buscado. */
  blocks: GuardBlock[];
  /** Personal de obras que coincide, con lo que dice su obra hoy. */
  workers: LookupWorker[];
  eventGuests: LookupEventGuest[];
  persons: LookupPerson[];
  vehicles: {
    plate: string;
    brand: string | null;
    model: string | null;
    color: string | null;
    lotId: string | null;
    lotCode: string | null;
    personId: string | null;
  }[];
  lots: { lotId: string; code: string; block: string | null }[];
  inside: {
    entryId: string;
    fullName: string;
    documentNumber: string | null;
    plate: string | null;
    /** Si llegó como acompañante en un vehículo, la patente del que manejaba. */
    ridesWithPlate: string | null;
    category: MovementCategory;
    lotCode: string;
    since: string;
  }[];
  /** Resultado de leer un QR: null si lo buscado no era un código. */
  qr: 'ok' | 'invalid' | 'other_community' | null;
  authorizations: LookupAuthorization[];
}
export interface GuardLot {
  lotId: string;
  code: string;
  block: string | null;
  residents: { personId: string; fullName: string; kind: LinkKind; phone: string | null; canApprove: boolean }[];
  /** Residentes que responden desde el portal. Si no hay ninguno, la consulta es por teléfono. */
  portalRecipients: string[];
}

// ---- Invitaciones y autorizaciones ----

export type AuthorizationKind = 'single' | 'range' | 'permanent';
export type AuthorizationCategory = 'visit' | 'delivery' | 'service' | 'employee' | 'provider';
export type AuthorizationState = 'valid' | 'upcoming' | 'out_of_schedule' | 'expired' | 'used' | 'revoked';

interface AuthorizationTerms {
  kind: AuthorizationKind;
  category: AuthorizationCategory;
  guestName: string;
  plate: string | null;
  companions: number;
  validFrom: string;
  validUntil: string | null;
  weekdays: number[] | null;
  timeFrom: string | null;
  timeUntil: string | null;
  /** Permanencia máxima propia de un delivery o servicio anunciado por horas, en minutos. */
  stayMinutes?: number | null;
  state: AuthorizationState;
}

/** Autorización como la ve el residente en su portal. */
export interface Authorization extends AuthorizationTerms {
  id: string;
  lotId: string;
  lotCode: string;
  guestDocument: string | null;
  /** El invitado completó sus datos y ya tiene su código. */
  guestReady: boolean;
  notes: string | null;
  createdByName: string;
  /** guard_phone: la cargó la guardia porque el vecino avisó por teléfono. */
  channel: AuthorizationChannel;
  createdAt: string;
  revokedAt: string | null;
  /** Motivo, si la anuló la administración o el jefe de seguridad. */
  revokeReason: string | null;
  uses: number;
  lastEntryAt: string | null;
  insideSince: string | null;
  /** Parte final del enlace que se le comparte al invitado. */
  link: string;
  canRevoke: boolean;
}

/** Autorización de cualquier UF, como la ve la administración en Invitaciones del barrio. */
export interface CommunityAuthorization extends AuthorizationTerms {
  id: string;
  lotId: string;
  lotCode: string;
  guestDocument: string | null;
  createdByName: string;
  channel: AuthorizationChannel;
  createdAt: string;
  revokedAt: string | null;
  revokedByName: string | null;
  revokeReason: string | null;
  /** Hora propia de toque de queda que le puso la administración. */
  curfewTime: string | null;
  hostCurrent: boolean;
  uses: number;
  lastEntryAt: string | null;
  insideSince: string | null;
}

/** Autorización como la ve la guardia al buscar. */
/** foot: llega a pie. vehicle: en vehículo, con patente y marca, modelo y color. */
export type GuestArrival = 'foot' | 'vehicle';

/** Dato que el invitado todavía tiene que completar en su página para recibir el código. */
export type GuestField = 'fullName' | 'documentNumber' | 'birthDate' | 'phone' | 'arrival' | 'plate' | 'vehicle';

export interface LookupAuthorization extends AuthorizationTerms {
  authorizationId: string;
  lotId: string;
  lotCode: string;
  guestDocument: string | null;
  /** Lo que completó el invitado en su página, para que la guardia no lo vuelva a pedir. */
  guestBirthDate: string | null;
  guestPhone: string | null;
  arrival: GuestArrival | null;
  vehicle: string | null;
  notes: string | null;
  invitedBy: string;
  channel: AuthorizationChannel;
  /** Invitación con la que llegó, cuando la guardia la generó para un acompañante. */
  companionOf: { authorizationId: string; guestName: string } | null;
  inside: { entryId: string; since: string } | null;
}

export type AuthorizationChannel = 'portal' | 'guard_phone' | 'guard_companion';

/** Residente vigente que puede autorizar una visita, como lo busca la guardia. */
export interface Authorizer {
  personId: string;
  fullName: string;
  phone: string | null;
  kind: LinkKind;
  lotId: string;
  lotCode: string;
}

/** Lo que ve el invitado al abrir su enlace. */
export interface PublicInvitation extends AuthorizationTerms {
  communityName: string;
  /** Dirección del barrio y teléfono de la guardia, si el barrio los cargó. */
  communityAddress: string | null;
  guardPhone: string | null;
  lotCode: string;
  hostName: string;
  hasDocument: boolean;
  documentHint: string | null;
  /** Lo que le falta completar para recibir el código. */
  missing: GuestField[];
  arrival: GuestArrival | null;
  vehicle: string | null;
  /** Texto del código QR, cuando ya se puede mostrar. */
  qr: string | null;
}

export interface PortalLot {
  lotId: string;
  code: string;
  block: string | null;
  kind: LinkKind;
  canAuthorizePermanent: boolean;
  /** Es titular hoy (propietario, o inquilino si la UF está alquilada) y arma su grupo familiar. */
  canManageHousehold: boolean;
}

/** Alguien que el titular sumó a su grupo familiar desde el portal. */
export interface HouseholdMember {
  linkId: string;
  personId: string;
  fullName: string;
  documentNumber: string | null;
  phone: string | null;
  birthDate: string | null;
  kind: 'cohabitant' | 'employee';
  addedBy: string;
  /** El propietario lo habilitó a crear autorizaciones permanentes. */
  mayAuthorizePermanent: boolean;
  portal: { state: 'none' | 'pending' | 'active'; userId: string | null };
}
/** Reglas del barrio con las que el portal arma el formulario de invitación. */
export interface PortalRules {
  /** Hoy en Argentina, AAAA-MM-DD. */
  today: string;
  maxDaysAhead: number;
  maxRangeDays: number;
  categories: Record<AuthorizationKind, AuthorizationCategory[]>;
}
export interface Portal {
  person: { id: string; fullName: string } | null;
  lots: PortalLot[];
  rules: PortalRules;
}

export interface LotMovement {
  id: string;
  direction: 'entry' | 'exit';
  occurredAt: string;
  category: MovementCategory;
  fullName: string;
  plate: string | null;
  companions: number;
  gateName: string;
  basis: 'registry' | 'consultation' | 'override' | 'authorization' | 'work' | 'event' | 'offline' | null;
  authorizedBy: string | null;
  approvalChannel: 'phone' | 'portal' | null;
}

// ---- Consulta a la UF por el portal ----

export type ConsultationState = 'waiting' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'used';

/** Consulta a la UF como la ve la guardia mientras espera la respuesta. */
export interface ConsultationRequest {
  id: string;
  state: ConsultationState;
  lotId: string;
  lotCode: string;
  personId: string | null;
  fullName: string;
  documentNumber: string | null;
  category: VisitCategory;
  plate: string | null;
  companions: number;
  notes: string | null;
  hasPhoto: boolean;
  createdAt: string;
  /** Segundos que faltan para llamar por teléfono, y para que el pedido venza. */
  secondsUntilCall: number;
  secondsUntilExpiry: number;
  /** Minutos que sirve una aprobación en este barrio. */
  approvalMinutes: number;
  answeredBy: string | null;
  answeredAt: string | null;
  recipients: string[];
  guardPostName: string;
}

/** Consulta de la guardia como la ve el residente en su portal: sin el documento de la visita. */
export interface PendingConsultation {
  id: string;
  lotId: string;
  lotCode: string;
  fullName: string;
  category: VisitCategory;
  plate: string | null;
  companions: number;
  notes: string | null;
  hasPhoto: boolean;
  createdAt: string;
  secondsLeft: number;
  guardPostName: string;
  gateName: string;
}

// ---- Libro de novedades y traspaso de turno ----

export type LogbookKind = 'general' | 'incident' | 'maintenance' | 'handover';

export interface LogbookEntry {
  id: string;
  kind: LogbookKind;
  body: string;
  createdAt: string;
  authorName: string;
  guardPostId: string;
  guardPostName: string;
  gateName: string;
  shiftId: string;
  /** Cuántas fotos tiene, de 0 a 3. */
  photos: number;
  /** Solo en una nota de traspaso: quién recibió el puesto y dejó constancia de haberla leído. */
  handover: { readBy: string | null; readAt: string | null } | null;
}
export interface LogbookList {
  entries: LogbookEntry[];
  /** Cuántas novedades hay en el período, aunque la lista traiga solo las últimas. */
  total: number;
  posts: { id: string; name: string; gateName: string }[];
}
/** Lo que dejó el turno anterior del puesto, para quien lo toma. */
export interface Handover {
  from: { shiftId: string; guardName: string; guardPostName: string; startedAt: string; endedAt: string | null } | null;
  entries: LogbookEntry[];
  readAt: string | null;
}

export type AnnouncementState = 'scheduled' | 'published' | 'withdrawn';

/** Un comunicado como lo ve la administración. */
export interface ManagedAnnouncement {
  id: string;
  title: string;
  body: string;
  authorName: string;
  createdAt: string;
  /** Desde cuándo lo ven los vecinos. */
  publishAt: string;
  state: AnnouncementState;
  withdrawn: { by: string; at: string } | null;
  reads: number;
  attachment: AnnouncementAttachment | null;
}
/** El PDF o la foto que va con un comunicado, sin el archivo. */
export interface AnnouncementAttachment {
  fileName: string | null;
  contentType: 'application/pdf' | 'image/jpeg';
  size: number;
}
export interface AnnouncementManage {
  announcements: ManagedAnnouncement[];
  /** Vecinos con cuenta en el portal: los que pueden leerlo. */
  audience: number;
}
export interface AnnouncementReads {
  readers: { name: string; lots: string[]; readAt: string }[];
  pending: { name: string; lots: string[] }[];
}
/** Un comunicado como lo ve el vecino. */
export interface Announcement {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
  readAt: string | null;
  attachment: AnnouncementAttachment | null;
}
export interface AnnouncementFeed {
  announcements: Announcement[];
  unread: number;
}
export interface AnnouncementSummary {
  unread: number;
  latest: Pick<Announcement, 'id' | 'title' | 'publishedAt' | 'readAt'> | null;
}

/** Reporte de movimientos de un período, con los guardias del barrio para filtrar. */
export interface MovementReport {
  movements: Movement[];
  /** Cuántos hay en el período, aunque la pantalla traiga solo los más nuevos. */
  total: number;
  guards: { id: string; name: string }[];
}

export interface RejectionRow {
  at: string;
  /** Rechazó la UF (por teléfono o desde el portal) o lo frenó la lista de bloqueo. */
  kind: 'consultation' | 'block';
  fullName: string;
  documentNumber: string | null;
  lotCode: string | null;
  detail: string;
  guardName: string | null;
  guardPostName: string | null;
}

export interface RejectionReport {
  rejections: RejectionRow[];
  total: number;
}

export interface OverstayRow {
  entryId: string;
  fullName: string;
  documentNumber: string | null;
  category: MovementCategory;
  lotCode: string;
  plate: string | null;
  enteredAt: string;
  /** Sin salida: sigue adentro. */
  exitedAt: string | null;
  maxStayMinutes: number;
  minutesOver: number;
  guardPostName: string;
}

export interface OverstayReport {
  overstays: OverstayRow[];
  total: number;
}

/** Un pago que el vecino informó con su comprobante, y en qué quedó. */
export interface PaymentReport {
  id: string;
  lotId: string;
  lotCode: string;
  amount: number;
  paidOn: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  reportedByName: string;
  fileName: string | null;
  contentType: 'application/pdf' | 'image/jpeg';
  createdAt: string;
  state: 'pending' | 'accepted' | 'rejected';
  reason: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
}

export interface CurfewRow {
  entryId: string;
  fullName: string;
  documentNumber: string | null;
  category: MovementCategory;
  lotCode: string;
  plate: string | null;
  enteredAt: string;
  curfewAt: string;
  exitedAt: string | null;
  minutesPast: number;
  guardPostName: string;
}

export interface CurfewReport {
  curfew: CurfewRow[];
  total: number;
}

export interface DayCounts {
  entries: number;
  exits: number;
  rejections: number;
  blocked: number;
  overstays: number;
  curfew: number;
}

export interface TotalsReport {
  from: string;
  to: string;
  days: (DayCounts & { day: string })[];
  posts: { id: string; name: string; entries: number; exits: number }[];
  categories: { category: MovementCategory; entries: number }[];
  total: DayCounts;
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  /** Qué se hizo, dicho en castellano por la API. */
  label: string;
  area: string;
  /** Null cuando lo hizo alguien sin cuenta, como un invitado con su enlace. */
  actorName: string | null;
  entity: string;
  entityId: string | null;
  detail: Record<string, unknown>;
  /** El detalle dicho en castellano por la API, con nombres en vez de códigos. */
  facts: AuditFact[];
}
export interface AuditFact {
  label: string;
  value: string;
}
export interface AuditList {
  entries: AuditEntry[];
  /** Para seguir leyendo hacia atrás; null cuando no hay más. */
  nextBefore: string | null;
  areas: { id: string; label: string }[];
}
/** La auditoría de la plataforma: lo que se hizo sin barrio. No se separa por área. */
export type PlatformAuditList = Omit<AuditList, 'areas'> & {
  /** Las acciones que hay en la auditoría de la plataforma, para filtrar. */
  actions: { id: string; label: string }[];
};

export type AccessRuleKey =
  | 'consultationTimeoutSeconds'
  | 'consultationAnswerMinutes'
  | 'approvalValidMinutes'
  | 'eventEarlyEntryMinutes'
  | 'rejectionHours'
  | 'parcelHistoryDays'
  | 'insuranceNoticeDays'
  | 'movementPhotoDays'
  | 'invitationMarginHours'
  | 'maxInvitationDays'
  | 'deliveryStayMinutes'
  | 'serviceStayMinutes';
export type AccessRules = Record<AccessRuleKey, number>;
export interface AccessRulesView {
  rules: AccessRules;
  factory: AccessRules;
  limits: Record<AccessRuleKey, { min: number; max: number }>;
  curfew: CurfewRules;
  /** Empleados y proveedores del padrón sin seguro o ART al día no entran. */
  requireInsurance: boolean;
}

/** Tipos de visita que pueden tener toque de queda, con la hora desde la que no pueden seguir adentro. */
export type CurfewCategory = 'visit' | 'delivery' | 'service' | 'provider' | 'employee';
export type CurfewRules = Record<CurfewCategory, string | null>;

// ---- Equipos del acceso ----

export type DeviceBrand = 'zkteco' | 'dahua' | 'hikvision' | 'shelly';
/** Los equipos que leen: cámara de patentes, facial y lector de TAG. */
export type DeviceKind = 'plate_camera' | 'face_terminal' | 'tag_reader';
/** Todo lo que se da de alta en Equipos: los que leen y el relé que abre la barrera. */
export type DeviceType = DeviceKind | 'barrier_relay';

/** Qué canal de qué relé abre la barrera de un equipo. */
export interface DeviceRelay {
  deviceId: string;
  deviceName: string;
  channel: number;
  channelName: string;
}
export type ReadDecision = 'opened' | 'guard' | 'refused' | 'no_shift' | 'repeat';

/** Equipo de un puesto, como lo ve la administración. La clave llega una sola vez, al darla. */
export interface Device {
  id: string;
  name: string;
  brand: DeviceBrand;
  kind: DeviceType;
  /** Un relé de barrera no mira un sentido: abre. */
  direction: 'entry' | 'exit' | null;
  /** Solo un relé de barrera: el nombre de la barrera de cada canal, en orden. */
  channelNames: string[] | null;
  /** Con qué relé abre su barrera este equipo; sin relé, la abre el propio equipo. */
  relay: DeviceRelay | null;
  /** El equipo está en un puesto del acceso o en un sector del barrio: uno de los dos. */
  guardPostId: string | null;
  guardPostName: string | null;
  gateName: string | null;
  sectorId: string | null;
  sectorName: string | null;
  createdAt: string;
  retiredAt: string | null;
  lastRead: { value: string; decision: ReadDecision; readAt: string } | null;
  /** Cuándo habló el agente del barrio con este equipo por última vez, y si fue hace menos de 2 minutos. */
  agentSeenAt: string | null;
  agentOnline: boolean;
  /** Solo la ve soporte, que configura los equipos. Nunca trae la clave del aparato. */
  connection?: DeviceConnection;
  key?: string;
  /** Solo en los terminales faciales: cómo van las fotos que le tocan. */
  faces?: FaceSummary | null;
}

/** La foto propia del vecino para los faciales, como la ve en el portal. */
export interface OwnFacePhoto {
  personId: string | null;
  photo: { id: string; uploadedBy: string; uploadedAt: string } | null;
  canUpload: boolean;
  hasDocument: boolean;
  faceTerminals: { loaded: number; total: number };
  /** Por qué no puede cargarla, si no puede. */
  message: string | null;
}

export type FaceState = 'loaded' | 'pending' | 'failed' | 'remove';

/** Fotos de un facial: las que le tocan y cómo están. */
export interface FaceSummary {
  expected: number;
  loaded: number;
  pending: number;
  failed: number;
  remove: number;
}

/** Una persona en un terminal facial. */
export interface FaceStatus {
  personId: string;
  fullName: string;
  lotCodes: string | null;
  state: FaceState;
  message: string | null;
  simulated: boolean;
  reportedAt: string | null;
}

/** Dónde está el equipo en la red del barrio y cómo entra el agente. */
export interface DeviceConnection {
  host: string | null;
  port: number | null;
  username: string | null;
  model: string | null;
  serialNumber: string | null;
  hasPassword: boolean;
}

/** Lo que leyó un equipo y lo que decidió SurPass. */
export interface DeviceRead {
  id: string;
  value: string;
  decision: ReadDecision;
  reason: string;
  fullName: string | null;
  lotCode: string | null;
  readAt: string;
  movementId: string | null;
  simulated: boolean;
  deviceId: string;
  deviceName: string;
  kind: DeviceKind;
  direction: 'entry' | 'exit';
  /** Si la guardia completó el movimiento desde esta lectura: quién entró o salió y quién lo registró. */
  assisted?: { movementId: string; fullName: string; byName: string; at: string } | null;
}

export interface ReadResult {
  readId: string;
  decision: ReadDecision;
  reason: string;
  fullName: string | null;
  lotCode: string | null;
  movementId: string | null;
}

export interface VehicleTag {
  id: string;
  tagNumber: string;
  vehicleId: string;
  plate: string;
  fullName: string | null;
  lotCode: string | null;
  createdAt: string;
}

export type ParcelState = 'waiting' | 'picked_up' | 'returned' | 'mistake';

export interface Parcel {
  id: string;
  lotId: string;
  lotCode: string;
  recipientName: string;
  carrier: string | null;
  description: string | null;
  pieces: number;
  receivedAt: string;
  /** Solo para la guardia y la administración. */
  receivedByName?: string;
  guardPostName: string;
  state: ParcelState;
  handedAt: string | null;
  pickedUpBy: string | null;
  handNote: string | null;
  handedByName?: string | null;
  /** Residentes de la UF con teléfono, para avisarles. Solo para la guardia y la administración. */
  contacts?: { fullName: string; phone: string }[];
  /** Fotos que sacó la guardia al recibirlo. */
  photos: number;
  /** Si quien lo retiró firmó en el puesto. */
  signed: boolean;
  /** A quién autorizó el vecino a retirarlo (vale la última). */
  pickupBy: { name: string; document: string | null; authorizedByName: string } | null;
}

export interface Amenity {
  id: string;
  name: string;
  description: string | null;
  opensAt: string;
  closesAt: string;
  maxHours: number;
  advanceDays: number;
  maxUpcomingPerLot: number;
  /** Cada reserva espera que la administración la apruebe. */
  requiresApproval: boolean;
  retiredAt: string | null;
  /** Precio por reserva, que pasa a las expensas de la UF. Nulo si es sin cargo. */
  price: number | null;
  /** Hasta cuántas horas antes el vecino cancela sin cargo. Nulo: el cargo siempre se anula. */
  freeCancelHours: number | null;
  lateCancelPercent: number | null;
}

export type BookingState = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

export interface Booking {
  id: string;
  amenityId: string;
  amenityName: string;
  lotId: string;
  lotCode: string;
  date: string;
  from: string;
  until: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  bookedByName: string;
  createdAt: string;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  /** Evento en pie armado sobre esta reserva. */
  eventTitle: string | null;
  needsApproval: boolean;
  state: BookingState;
  /** Motivo del rechazo, si la administración la rechazó. */
  reviewReason: string | null;
  reviewedByName: string | null;
  /** Precio del momento en que se reservó, si el espacio tiene cargo. */
  price: number | null;
  /** Plazo del momento para cancelar sin cargo, y hasta cuándo corre. */
  freeCancelHours: number | null;
  lateCancelPercent: number | null;
  freeCancelUntil: string | null;
  /** Cancelarla ahora (o cuando se canceló) deja el cargo en las expensas. */
  lateCancel: boolean;
}

/** Anotación en la lista de espera de un horario ocupado. */
export interface WaitlistEntry {
  id: string;
  amenityId: string;
  amenityName: string;
  lotId: string;
  lotCode: string;
  date: string;
  from: string;
  until: string;
  joinedByName: string;
  createdAt: string;
  bookingId: string | null;
  state: 'waiting' | 'booked' | 'left' | 'expired';
  /** Lugar entre los que esperan ese espacio, mientras espera. */
  position: number | null;
}

/** Lo ocupado de un día. De lo ajeno, el vecino no sabe de qué UF es. */
export interface AmenityDay {
  amenity: Amenity;
  date: string;
  bookings: { id: string; from: string; until: string; mine: boolean; lotCode: string | null; bookedByName: string | null }[];
}

export type RequestCategory = 'maintenance' | 'security' | 'administration' | 'neighbors' | 'other';
export type RequestStatus = 'open' | 'in_progress' | 'resolved' | 'rejected';

/** Un pedido o reclamo de una UF, como lo listan el portal y la bandeja de la administración. */
export interface ServiceRequest {
  id: string;
  lotId: string;
  lotCode: string;
  category: RequestCategory;
  title: string;
  description: string;
  createdByName: string;
  createdAt: string;
  status: RequestStatus;
  photos: number;
  updatesCount: number;
  lastActivityAt: string;
  /** A quién se le asignó, si a alguien (vale la última asignación). */
  assignedTo: { userId: string; fullName: string } | null;
  /** Solo para quien atiende: hasta cuándo contestar, cuándo se contestó y si se pasó. */
  dueAt?: string | null;
  answeredAt?: string | null;
  overdue?: boolean;
}

export interface RequestUpdate {
  id: string;
  message: string;
  /** El estado al que pasó el pedido con este mensaje; nulo si solo se escribió. */
  status: RequestStatus | null;
  fromStaff: boolean;
  authorName: string;
  createdAt: string;
  /** Fotos adjuntas al mensaje. */
  photos: number;
}

export interface ServiceRequestDetail extends ServiceRequest {
  updates: RequestUpdate[];
}

/** Punto de control, como lo ve quien arma las rondas: con el código para imprimir. */
export interface Checkpoint {
  id: string;
  name: string;
  hint: string | null;
  code: string;
  retiredAt: string | null;
}

export interface PatrolRoute {
  id: string;
  name: string;
  maxMinutes: number;
  /** Días (1 lunes … 7 domingo) y horarios de salida de las rondas programadas. */
  weekdays: number[];
  times: string[];
  retiredAt: string | null;
  /** En el orden del recorrido, sin los códigos. */
  checkpoints: { id: string; name: string; hint: string | null }[];
}

export type PatrolStatus = 'in_progress' | 'completed' | 'incomplete';

/** Una ronda programada de hoy y cómo va. */
export interface PatrolSlot {
  routeId: string;
  routeName: string;
  time: string;
  state: 'upcoming' | 'due' | 'missed' | 'in_progress' | 'done';
  patrol: { id: string; guardName: string; startedAt: string; endedAt: string | null } | null;
}

export interface PatrolSchedule {
  date: string;
  slots: PatrolSlot[];
}

export interface PatrolRound {
  id: string;
  routeId: string;
  routeName: string;
  guardName: string;
  startedAt: string;
  maxMinutes: number;
  endedAt: string | null;
  endNote: string | null;
  late: boolean;
  status: PatrolStatus;
  scanned: number;
  total: number;
  points: { checkpointId: string; name: string; scannedAt: string | null }[];
}

export type DutySlotStatus = 'upcoming' | 'absent' | 'present' | 'on_leave';

export type DutyLeaveKind = 'day_off' | 'vacation' | 'sick' | 'other';

/** Un franco o una licencia de alguien de la guardia, por días. */
export interface DutyLeave {
  id: string;
  userId: string;
  guardName: string;
  kind: DutyLeaveKind;
  fromDate: string;
  toDate: string;
  note: string | null;
  createdAt: string;
  createdByName: string;
}

/** Un turno del cuadrante de la guardia y cómo se cumplió. */
export interface DutySlot {
  id: string;
  userId: string;
  guardName: string;
  guardPostId: string | null;
  guardPostName: string | null;
  /** Día en que empieza, AAAA-MM-DD; "until" menor que "from" termina al día siguiente. */
  date: string;
  from: string;
  until: string;
  startsAt: string;
  endsAt: string;
  plannedMinutes: number;
  status: DutySlotStatus;
  late: boolean;
  lateMinutes: number;
  leftEarly: boolean;
  onDuty: boolean;
  arrivedAt: string | null;
  leftAt: string | null;
  workedMinutes: number;
  /** El franco o la licencia que tiene ese día, si tiene. */
  leave: { id: string; kind: DutyLeaveKind } | null;
  /** Si cubre el turno de otra persona, quién era. */
  replacesName: string | null;
}

/** Un turno que alguien abrió sin tenerlo en el cuadrante. */
export interface UnplannedShift {
  shiftId: string;
  userId: string;
  guardName: string;
  guardPostName: string;
  startedAt: string;
  endedAt: string | null;
  onDuty: boolean;
  workedMinutes: number;
}

export interface AttendanceReport {
  slots: DutySlot[];
  unplanned: UnplannedShift[];
}

export interface DutyGuard {
  id: string;
  fullName: string;
  role: string;
}

export interface DutyPost {
  id: string;
  name: string;
  gateName: string;
}

export type InfractionCategory = 'noise' | 'speeding' | 'pets' | 'works' | 'waste' | 'parking' | 'other';
export type InfractionStatus = 'pending' | 'appealed' | 'fined' | 'warning' | 'dismissed';

/** Un acta de infracción al reglamento contra una UF, con su descargo y su resolución si las hay. */
export interface Infraction {
  id: string;
  lotId: string;
  lotCode: string;
  category: InfractionCategory;
  occurredAt: string;
  place: string | null;
  description: string;
  plate: string | null;
  reportedByName: string;
  createdAt: string;
  status: InfractionStatus;
  photos: number;
  /** Fotos del descargo de la UF. */
  appealPhotos: number;
  /** Solo para quien ve todas las actas: sanciones de la UF por lo mismo en el año anterior. */
  priorCount?: number;
  /** La multa que sugiere el reglamento por la vez que es; nula si el tipo no tiene monto. */
  suggestedFine?: number | null;
  appeal: { authorName: string; text: string; createdAt: string } | null;
  decision: {
    outcome: 'fined' | 'warning' | 'dismissed';
    fineAmount: number | null;
    reason: string;
    decidedByName: string;
    decidedAt: string;
  } | null;
}

export type PollKind = 'per_person' | 'per_unit';
/** Cómo cuenta cada voto de una votación por UF: uno por UF, o el coeficiente de expensas de la UF. */
export type PollWeighting = 'unit' | 'share' | 'both' | 'area';
export interface PollResult {
  optionId: string;
  label: string;
  votes: number;
  /** En una votación por coeficiente, la suma del coeficiente de las UF que la eligieron. */
  weight: number | null;
}
/** Una encuesta o votación. Resultado y total llegan nulos mientras está abierta, salvo a la administración. */
export type PollMajority = 'plurality' | 'absolute' | 'two_thirds' | 'unanimous';
export type MajorityBase = 'votes' | 'eligible';

export interface Poll {
  id: string;
  title: string;
  description: string | null;
  kind: PollKind;
  closesAt: string;
  createdAt: string;
  createdByName: string;
  status: 'open' | 'closed';
  closedAt: string | null;
  closedByName: string | null;
  options: { id: string; label: string }[];
  results: PollResult[] | null;
  votes: number | null;
  weighting: PollWeighting;
  /** Qué parte de lo habilitado tiene que votar para que valga (solo votaciones por UF). */
  quorumPercent: number | null;
  /** Las UF habilitadas al publicar, y la suma de su coeficiente si se vota por coeficiente. */
  eligibleUnits: number | null;
  eligibleShare: number | null;
  /** Cuántas UF (o personas) votaron, y cuánto coeficiente. Nulo para el vecino mientras está abierta. */
  participation: { units: number; share: number | null } | null;
  quorumReached: boolean | null;
  /** Qué hace falta para ganar y sobre qué se cuenta (solo votaciones por UF). */
  majority: PollMajority;
  majorityBase: MajorityBase;
  /** Si la más votada juntó la mayoría pedida, al cerrar. Nulo sin mayoría especial. */
  majorityReached: boolean | null;
  /** Con doble exigencia y cerrada: si por UF y por coeficiente ganó la misma opción. */
  countsAgree: boolean | null;
  /** La opción que ganó, que dice la API al cerrar: nula con empate o sin quórum. */
  winnerOptionId: string | null;
  /** Solo para quien vota: si ya votó, y en una votación por UF, cada UF suya. */
  voted?: boolean;
  myLots?: { lotId: string; code: string; voted: boolean }[] | null;
}

export type LedgerKind = 'fee' | 'fine' | 'payment' | 'reversal' | 'interest' | 'transfer' | 'booking' | 'refund';
export type PaymentMethod = 'transfer' | 'cash' | 'check' | 'other' | 'mercadopago';
/** Cómo cobra el barrio en línea: su cuenta de Mercado Pago o, para probar, el cobro simulado. */
export type OnlineProvider = 'mercadopago' | 'simulator';
export interface OnlinePaymentSettings {
  provider: OnlineProvider | null;
  /** Los últimos caracteres del access token cargado. */
  tokenHint: string | null;
  /** Adónde manda Mercado Pago los avisos de pago; null si SurPass no está publicado en internet. */
  webhookUrl: string | null;
  simulatorAvailable: boolean;
}
/** Facturación de SurPass a cada barrio (consola de la plataforma). */
export interface BillingPlan {
  code: string;
  name: string;
  pricePerUnit: number;
  setupFee: number;
}
export type BillTo = 'community' | 'organization';
export interface BillingSubscription {
  communityId: string;
  communityName: string;
  organizationName: string | null;
  activeUnits: number;
  plan: string | null;
  billTo: BillTo | null;
  startsOn: string | null;
  endsOn: string | null;
}
export type InvoiceStatus = 'pending' | 'paid' | 'void';
export interface BillingInvoice {
  id: string;
  communityId: string;
  period: string;
  billTo: BillTo;
  customerName: string;
  communityName: string;
  planName: string;
  units: number;
  unitPrice: number;
  setupFee: number;
  total: number;
  status: InvoiceStatus;
  paidOn: string | null;
  paymentReference: string | null;
  voidReason: string | null;
  createdAt: string;
}
/** Un pago en línea que empezó el vecino. */
export interface PaymentIntent {
  id: string;
  lotId: string;
  lotCode: string;
  amount: number;
  provider: OnlineProvider;
  createdByName: string;
  createdAt: string;
  paid: boolean;
}
/** Un movimiento de la cuenta de una UF: lo que debe suma, lo que pagó resta. */
export interface LedgerEntry {
  id: string;
  lotId: string;
  kind: LedgerKind;
  amount: number;
  concept: string;
  dueDate: string | null;
  method: PaymentMethod | null;
  reference: string | null;
  paidOn: string | null;
  reverses: string | null;
  reason: string | null;
  createdByName: string;
  createdAt: string;
  reversedBy: string | null;
  partlyReversed: boolean;
  refunded: number;
}
export interface FeeAccount {
  lotId: string;
  code: string;
  balance: number;
  entries: LedgerEntry[];
}
export interface FeeBalance {
  lotId: string;
  code: string;
  balance: number;
  lastPaymentOn: string | null;
  /** Coeficiente de expensas (porcentaje); nulo: no entra en el reparto de un total. */
  share: number | null;
}
export interface FeePeriod {
  id: string;
  period: string;
  dueDate: string;
  issuedByName: string;
  createdAt: string;
  units: number;
  total: number;
}

// ---- Seguros y ART con archivo ----

export interface InsuranceDocument {
  id: string;
  insurer: string | null;
  policyNumber: string | null;
  validUntil: string;
  fileName: string | null;
  contentType: 'application/pdf' | 'image/jpeg';
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  /** Retirado: se cargó por error, no cuenta para el vencimiento. */
  state: 'valid' | 'expired' | 'withdrawn';
  withdrawal: { reason: string; byName: string; at: string } | null;
}

// ---- Sectores del barrio ----

export type SectorAudience = 'owner' | 'cohabitant' | 'tenant' | 'employee' | 'provider';

/** Gimnasio, sauna, playroom, SUM: con sus equipos, días, horario y quiénes entran. */
export interface Sector {
  id: string;
  name: string;
  audience: SectorAudience[];
  /** 0 es domingo. */
  days: number[];
  opensAt: string | null;
  closesAt: string | null;
  createdAt: string;
  retiredAt: string | null;
  devices: {
    id: string;
    name: string;
    kind: DeviceType;
    brand: DeviceBrand;
    direction: 'entry' | 'exit' | null;
    retiredAt: string | null;
  }[];
  activeBlocks: number;
}

/** Quién no entra a un sector: una persona del padrón o toda una UF. */
export interface SectorBlock {
  id: string;
  sectorId: string;
  personId: string | null;
  fullName: string | null;
  lotId: string | null;
  lotCode: string | null;
  reason: string;
  validUntil: string | null;
  createdByName: string;
  createdAt: string;
  state: 'active' | 'lifted' | 'expired';
  liftedByName: string | null;
  liftReason: string | null;
  liftedAt: string | null;
}

/** Lo que leyó un equipo del sector y lo que se decidió. */
export interface SectorRead {
  id: string;
  value: string;
  decision: ReadDecision;
  reason: string;
  fullName: string | null;
  lotCode: string | null;
  readAt: string;
  simulated: boolean;
  deviceName: string;
  direction: 'entry' | 'exit';
}

/** El acta de una votación cerrada, para imprimir. */
export interface PollMinutes {
  poll: Poll;
  /** Las UF que votaron, nunca qué votó cada una. */
  votedLots: string[];
  generatedAt: string;
}

/** Un documento del barrio (reglamento, formulario, acta), sin el archivo. */
export interface CommunityDocument {
  id: string;
  title: string;
  category: 'rules' | 'form' | 'meeting_minutes' | 'other';
  audience: 'residents' | 'staff' | 'all';
  description: string | null;
  fileName: string | null;
  contentType: 'application/pdf' | 'image/jpeg';
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  state: 'active' | 'withdrawn';
  withdrawnReason: string | null;
  withdrawnBy: string | null;
  withdrawnAt: string | null;
}

/** Lo que un rol del personal o de la guardia puede hacer en el barrio, acción por acción. */
export interface PermissionsView {
  roles: { role: Role; actions: { action: string; factory: boolean; allowed: boolean }[] }[];
  labels: Record<string, string>;
}
