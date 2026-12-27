import type {
  DutyLeaveKind,
  DutySlot,
  PatrolSlot,
  InfractionCategory,
  InfractionStatus,
  ParcelState,
  PatrolStatus,
  RequestCategory,
  RequestStatus,
  AnnouncementState,
  AuthorizationCategory,
  AuthorizationState,
  DeviceBrand,
  DeviceKind,
  DeviceType,
  ReadDecision,
  EmergencyKind,
  EmergencyOutcome,
  EventGuestState,
  EventState,
  WorkerState,
  LinkKind,
  LogbookKind,
  LotStatus,
  Movement,
  MovementCategory,
  LedgerKind,
  PaymentIntent,
  BillTo,
  BillingInvoice,
  InvoiceStatus,
  PaymentMethod,
  PollKind,
  PollWeighting,
  PollMajority,
  MajorityBase,
  Role,
} from './types';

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
  occupied: 'Ocupada',
  vacant: 'Desocupada',
  under_construction: 'En obra',
};

export const COMMUNITY_KIND_LABEL = { barrio: 'Barrio', country: 'Country', club: 'Club' } as const;

export const WORKER_STATE_LABEL: Record<WorkerState, string> = {
  valid: 'Puede entrar',
  upcoming: 'La obra todavía no empezó',
  ended: 'La obra venció',
  closed: 'La obra está terminada',
  insurance_expired: 'Seguro vencido',
  out_of_schedule: 'Fuera del día u horario de la obra',
};

export const EVENT_STATE_LABEL: Record<EventState, string> = {
  upcoming: 'Por empezar',
  open: 'La guardia ya deja entrar',
  ended: 'Terminado',
  cancelled: 'Cancelado',
};

export const EVENT_GUEST_STATE_LABEL: Record<EventGuestState, string> = {
  valid: 'Puede entrar',
  upcoming: 'Todavía no se puede entrar',
  ended: 'El evento terminó',
  cancelled: 'El evento se canceló',
  host_gone: 'Quien lo armó ya no es residente de la UF',
};

export const EMERGENCY_KIND_LABEL: Record<EmergencyKind, string> = {
  medical: 'Emergencia médica',
  security: 'Robo o intrusión',
  fire: 'Incendio',
  other: 'Otra emergencia',
};

export const EMERGENCY_OUTCOME_LABEL: Record<EmergencyOutcome, string> = {
  attended: 'Atendida',
  false_alarm: 'Falsa alarma',
  cancelled: 'Cancelada por quien avisó',
};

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

/** Día y hora de un hecho, en hora de Argentina: 18/12/2026 14:05. */
export const formatDayTime = (iso: string) => `${formatDate(dayOf(iso))} ${formatTime(iso)}`;

/**
 * Fecha y hora elegidas en un formulario (AAAA-MM-DDTHH:MM), tomadas como hora de Argentina
 * aunque el panel se abra desde otro huso. Argentina no cambia la hora: siempre es UTC-3.
 */
export function argentinaLocalToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const at = new Date(`${local}:00-03:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Cuántos vecinos leyeron un comunicado, sobre los que tienen cuenta en el portal. */
export function readsText(reads: number, audience: number): string {
  const neighbours = (n: number) => `${n} ${n === 1 ? 'vecino' : 'vecinos'} con cuenta`;
  if (reads > audience) return `Lo leyeron ${reads} personas; hoy hay ${neighbours(audience)}`;
  if (audience === 0) return 'Todavía no hay vecinos con cuenta en el portal';
  if (reads === 0) return `Todavía no lo leyó nadie, de ${neighbours(audience)}`;
  if (reads === audience) return audience === 1 ? 'Lo leyó el único vecino con cuenta' : `Lo leyeron los ${neighbours(audience)}`;
  return `${reads === 1 ? 'Lo leyó' : 'Lo leyeron'} ${reads} de ${neighbours(audience)}`;
}

/** 95 minutos se leen "1 h 35 min". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** Lo que falta de una cuenta regresiva: 75 segundos se leen 1:15. */
export function formatCountdown(seconds: number): string {
  const left = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/** Quién autorizó una visita sin aviso y por dónde respondió. */
export function approvedByText(name: string | null, channel: 'phone' | 'portal' | null): string {
  const where = channel === 'portal' ? ' desde el portal' : channel === 'phone' ? ' por teléfono' : '';
  return `Autorizó ${name}${where}`;
}

/** Por qué se permitió el ingreso, en palabras del puesto. Un egreso no lleva motivo. */
export function basisText(
  movement: Pick<Movement, 'direction' | 'basis' | 'invitedBy' | 'approvedBy' | 'approvalChannel' | 'overrideReason'>,
): string {
  if (movement.direction === 'exit') return '';
  if (movement.basis === 'registry') return 'Padrón';
  if (movement.basis === 'authorization') return `Invitación de ${movement.invitedBy}`;
  if (movement.basis === 'consultation') return approvedByText(movement.approvedBy, movement.approvalChannel);
  if (movement.basis === 'work') return 'Obra de la UF';
  if (movement.basis === 'event') return `Evento de ${movement.invitedBy}`;
  if (movement.basis === 'offline') return 'Sin conexión, sin verificar';
  return `Supervisor: ${movement.overrideReason}`;
}

/** 27123456 se lee 27.123.456. Lo que no es un número queda como está. */
export function formatDocument(value: string | null): string {
  if (!value) return '';
  return /^\d{7,8}$/.test(value) ? value.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : value;
}

/** Quién viene, dicho para el residente que invita y para el invitado. */
export const AUTHORIZATION_CATEGORY_LABEL: Record<AuthorizationCategory, string> = {
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
  employee: 'Personal de la casa',
  provider: 'Proveedor',
};

export const AUTHORIZATION_STATE_LABEL: Record<AuthorizationState, string> = {
  valid: 'Vigente',
  upcoming: 'Todavía no rige',
  out_of_schedule: 'Fuera de su horario',
  expired: 'Vencida',
  used: 'Usada',
  revoked: 'Anulada',
};

export const ANNOUNCEMENT_STATE_LABEL: Record<AnnouncementState, string> = {
  scheduled: 'Programado',
  published: 'Publicado',
  withdrawn: 'Retirado',
};

export const LOGBOOK_KIND_LABEL: Record<LogbookKind, string> = {
  general: 'Novedad',
  incident: 'Incidente',
  maintenance: 'Mantenimiento',
  handover: 'Nota de traspaso',
};

/** Lo que no coincidió con la invitación al entrar, dicho para el puesto y el supervisor. */
export const REVIEW_FLAG_LABEL: Record<string, string> = {
  document_mismatch: 'el documento no coincide con el de la invitación',
  plate_mismatch: 'la patente no coincide con la de la invitación',
  offline_unverified: 'se registró sin conexión y no se pudo verificar',
  offline_blocked: 'se registró sin conexión y tenía prohibido el ingreso',
};

const WEEKDAY_NAMES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const capitalize = (text: string) => text[0].toUpperCase() + text.slice(1);

/** Días de la semana en palabras: [1, 2, 3, 4, 5] se lee "Lunes a viernes". 1 es lunes y 7 es domingo. */
export function weekdaysText(days: number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return 'Todos los días';
  const names = sorted.map((day) => WEEKDAY_NAMES[day - 1]);
  const consecutive = sorted.every((day, i) => i === 0 || day === sorted[i - 1] + 1);
  if (consecutive && names.length >= 3) return capitalize(`${names[0]} a ${names[names.length - 1]}`);
  if (names.length === 1) return capitalize(names[0]);
  return capitalize(`${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`);
}

/** Los horarios de las rondas como se escriben en el formulario: "8:00, 14:30; 22:00". */
export function splitTimes(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((t) => (/^\d:\d\d$/.test(t) ? `0${t}` : t));
}

/** Cuándo sale cada ronda programada de un recorrido, en una línea. */
export function patrolScheduleText(weekdays: number[], times: string[]): string {
  if (times.length === 0) return 'Sin horarios: se hace cuando haga falta';
  const list = times.length === 1 ? times[0] : `${times.slice(0, -1).join(', ')} y ${times[times.length - 1]}`;
  return `${weekdaysText(weekdays)} a las ${list}`;
}

/** Cuándo vale una autorización, en una línea. */
export function describeValidity(a: {
  kind: 'single' | 'range' | 'permanent';
  validFrom: string;
  validUntil: string | null;
  weekdays: number[] | null;
  timeFrom: string | null;
  timeUntil: string | null;
}): string {
  if (a.kind === 'single') {
    return a.timeFrom && a.timeUntil
      ? `El ${formatDate(a.validFrom)}, de ${a.timeFrom} a ${a.timeUntil}`
      : `El ${formatDate(a.validFrom)}`;
  }
  if (a.kind === 'range') return `Del ${formatDate(a.validFrom)} al ${formatDate(a.validUntil)}`;
  const allDay = a.timeFrom === '00:00' && a.timeUntil === '23:59';
  const hours = allDay ? 'a cualquier hora' : `de ${a.timeFrom} a ${a.timeUntil}`;
  const until = a.validUntil ? `, hasta el ${formatDate(a.validUntil)}` : '';
  return `${weekdaysText(a.weekdays ?? [])}, ${hours}${until}`;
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
  /** Dar a un residente su acceso al portal del propietario. */
  grantPortal: (actions: string[]) => actions.includes('users.manage'),
  invite: (actions: string[]) => actions.includes('invitations.create'),
  /** Cargar y levantar bloqueos. El puesto los ve en la búsqueda, sin esta pantalla. */
  manageBlocks: (actions: string[]) => actions.includes('blocklist.manage'),
  /** Cargar obras de las UF y su personal. */
  manageWorks: (actions: string[]) => actions.includes('works.manage'),
  /** Dar de alta equipos del acceso, asignar TAG y simular lecturas. */
  manageDevices: (actions: string[]) => actions.includes('devices.manage'),
  manageTags: (actions: string[]) => actions.includes('tags.manage'),
  viewDevices: (actions: string[]) =>
    ['devices.view', 'devices.manage', 'tags.manage'].some((a) => actions.includes(a)),
  /** Pantalla de paquetes: la guardia los recibe y entrega; la administración ve el historial. */
  parcels: (actions: string[]) => actions.includes('parcels.receive') || actions.includes('parcels.view_all'),
  receiveParcels: (actions: string[]) => actions.includes('parcels.receive'),
  /** Los paquetes de sus UF, en el portal. */
  ownParcels: (actions: string[]) => actions.includes('parcels.view_own_lot'),
  /** Ver en el portal las obras de su UF. */
  ownWorks: (actions: string[]) => actions.includes('works.view_own_lot'),
  /** Sectores del barrio: armarlos, y bloquear a alguien en uno. */
  manageSectors: (actions: string[]) => actions.includes('sectors.manage'),
  blockSectors: (actions: string[]) => actions.includes('sectors.block'),
  sectors: (actions: string[]) => actions.includes('sectors.manage') || actions.includes('sectors.block'),
  /** Cargar su propia foto para los faciales desde el portal. */
  ownFacePhoto: (actions: string[]) => actions.includes('faces.upload_own'),
  allEvents: (actions: string[]) => actions.includes('events.view_all'),
  allInvitations: (actions: string[]) => actions.includes('invitations.view_all'),
  manageInvitations: (actions: string[]) => actions.includes('invitations.manage'),
  /** Dar de alta los espacios comunes y ver todas las reservas. */
  manageAmenities: (actions: string[]) => actions.includes('amenities.manage'),
  /** Reservar un espacio común desde el portal. */
  book: (actions: string[]) => actions.includes('amenities.book'),
  /** Bandeja de pedidos y reclamos de todo el barrio. */
  manageRequests: (actions: string[]) => actions.includes('requests.manage'),
  /** Escribir un pedido o reclamo por su UF desde el portal. */
  createRequests: (actions: string[]) => actions.includes('requests.create'),
  requests: (actions: string[]) => actions.includes('requests.manage') || actions.includes('requests.create'),
  /** Armar los puntos de control y los recorridos. */
  managePatrols: (actions: string[]) => actions.includes('patrols.manage'),
  /** Ver las rondas de cada día. */
  patrols: (actions: string[]) => actions.includes('patrols.view_all') || actions.includes('patrols.manage'),
  /** Hacer una ronda marcando los puntos. */
  walkPatrols: (actions: string[]) => actions.includes('patrols.walk'),
  /** Labrar un acta de infracción contra una UF. */
  reportInfractions: (actions: string[]) => actions.includes('infractions.report'),
  /** Ver las actas de todo el barrio. */
  infractions: (actions: string[]) => actions.includes('infractions.view_all'),
  /** Resolver un acta: multa, apercibimiento o anulación. */
  decideInfractions: (actions: string[]) => actions.includes('infractions.manage'),
  /** Ver en el portal las actas de su UF y mandar el descargo. */
  ownInfractions: (actions: string[]) =>
    actions.includes('infractions.view_own_lot') && !actions.includes('infractions.view_all'),
  /** Liquidar expensas, registrar pagos y ver la cuenta de cada UF. */
  manageFees: (actions: string[]) => actions.includes('fees.manage'),
  /** Ver en el portal la cuenta de su UF. */
  ownFees: (actions: string[]) => actions.includes('fees.view_own_lot') && !actions.includes('fees.manage'),
  fees: (actions: string[]) => actions.includes('fees.manage') || actions.includes('fees.view_own_lot'),
  /** Publicar encuestas y votaciones, ver el conteo en vivo y cerrarlas. */
  managePolls: (actions: string[]) => actions.includes('polls.manage'),
  /** Votar desde el portal. */
  votePolls: (actions: string[]) => actions.includes('polls.vote'),
  polls: (actions: string[]) => actions.includes('polls.manage') || actions.includes('polls.vote'),
  /** Armar el cuadrante de la guardia y ver quién vino. */
  attendance: (actions: string[]) => actions.includes('attendance.manage'),
  /** Avisar una emergencia desde el portal. */
  raiseEmergency: (actions: string[]) => actions.includes('emergencies.raise'),
  /** Ver, tomar y cerrar emergencias desde el puesto. */
  respondEmergencies: (actions: string[]) => actions.includes('emergencies.respond'),
  /** Historial de emergencias del barrio. */
  emergencyHistory: (actions: string[]) => actions.includes('emergencies.view_all'),
  /** Armar el grupo familiar desde el portal. La administración lo hace desde la ficha de la UF. */
  manageHousehold: (actions: string[]) => actions.includes('household.manage') && actions.includes('invitations.create'),
  viewOwnLot: (actions: string[]) => actions.includes('movements.view_own_lot'),
  /** Leer el libro de novedades: quien lo escribe y quien ve todo lo que pasa en el barrio. */
  logbook: (actions: string[]) => actions.includes('logbook.write') || actions.includes('movements.view_all'),
  writeLogbook: (actions: string[]) => actions.includes('logbook.write'),
  /** Responder desde el portal las consultas de la guardia por visitas sin aviso. */
  respondConsultations: (actions: string[]) => actions.includes('guard_queries.respond'),
  /** Buscar movimientos de cualquier período y descargarlos. */
  reports: (actions: string[]) => actions.includes('movements.view_all'),
  /** Leer la auditoría: completa o solo la de la guardia, según lo que diga la API. */
  audit: (actions: string[]) => actions.includes('audit.view') || actions.includes('audit.view_security'),
  publishAnnouncements: (actions: string[]) => actions.includes('announcements.publish'),
  /** Documentos del barrio: cargarlos y retirarlos, o leer los suyos. */
  manageDocuments: (actions: string[]) => actions.includes('documents.manage'),
  documents: (actions: string[]) => actions.includes('documents.view') || actions.includes('documents.manage'),
  /** Leer los comunicados como vecino. Quien publica los ve en su propia lista, con las lecturas. */
  readAnnouncements: (actions: string[]) =>
    actions.includes('movements.view_own_lot') && !actions.includes('announcements.publish'),
  announcements: (actions: string[]) =>
    actions.includes('announcements.publish') || actions.includes('movements.view_own_lot'),
  /** Pantalla de inicio con lo que hay que mirar hoy: la del vecino o la de la administración. */
  home: (actions: string[]) =>
    ['movements.view_own_lot', 'movements.view_all', 'fees.manage', 'infractions.view_all'].some((a) =>
      actions.includes(a),
    ),
};

/** Primera sección que este usuario puede abrir en un barrio, o null si ninguna. */
export function homeSection(
  actions: string[],
):
  | 'guardia'
  | 'inicio'
  | 'invitaciones'
  | 'mi-lote'
  | 'padron'
  | 'movimientos'
  | 'usuarios'
  | 'accesos'
  | 'pedidos'
  | 'ronda'
  | null {
  if (can.guardPost(actions)) return 'guardia';
  if (can.home(actions)) return 'inicio';
  if (can.invite(actions)) return 'invitaciones';
  if (can.viewOwnLot(actions)) return 'mi-lote';
  if (can.readRegistry(actions)) return 'padron';
  if (can.viewMovements(actions)) return 'movimientos';
  if (can.manageUsers(actions)) return 'usuarios';
  if (can.configure(actions)) return 'accesos';
  if (can.manageRequests(actions)) return 'pedidos';
  if (can.walkPatrols(actions)) return 'ronda';
  return null;
}

export const DEVICE_BRAND_LABEL: Record<DeviceBrand, string> = {
  zkteco: 'ZKTeco',
  dahua: 'Dahua',
  hikvision: 'Hikvision',
  shelly: 'Shelly',
};

export const DEVICE_KIND_LABEL: Record<DeviceType, string> = {
  plate_camera: 'Cámara de patentes',
  face_terminal: 'Terminal facial',
  tag_reader: 'Lector de TAG',
  barrier_relay: 'Relé de barrera',
};

/** Los relés Shelly con red que se usan para las barreras, con cuántas barreras maneja cada uno. */
export const RELAY_MODELS = [
  { model: 'Shelly Pro 1', channels: 1 },
  { model: 'Shelly Pro 2', channels: 2 },
  { model: 'Shelly Pro 3', channels: 3 },
] as const;

/** Qué es cada equipo y hacia dónde mira, en pocas palabras. */
export function deviceSummary(d: { kind: DeviceType; brand: DeviceBrand; direction: 'entry' | 'exit' | null }) {
  const what = `${DEVICE_KIND_LABEL[d.kind]} ${DEVICE_BRAND_LABEL[d.brand]}`;
  return d.direction ? `${what} · ${DIRECTION_LABEL[d.direction]}` : what;
}

/** Si el agente del barrio está hablando con el equipo, según lo que anotó la API. */
export function agentStatus(d: { agentOnline: boolean; agentSeenAt: string | null }): { online: boolean; text: string } {
  if (d.agentOnline) return { online: true, text: 'Conectado con el agente del barrio' };
  if (!d.agentSeenAt) return { online: false, text: 'El agente del barrio todavía no se conectó' };
  return { online: false, text: `Sin conexión con el agente desde el ${formatDayTime(d.agentSeenAt)}` };
}

/** Qué lee cada equipo, para pedirlo en el simulador. */
export const DEVICE_VALUE_LABEL: Record<DeviceKind, string> = {
  plate_camera: 'Patente',
  face_terminal: 'DNI de la persona reconocida',
  tag_reader: 'Número del TAG',
};

export const DIRECTION_LABEL: Record<'entry' | 'exit', string> = { entry: 'Entrada', exit: 'Salida' };

export const READ_DECISION_LABEL: Record<ReadDecision, string> = {
  opened: 'Abrió',
  guard: 'Decidí vos',
  refused: 'Bloqueado',
  no_shift: 'Sin guardia',
  repeat: 'Repetida',
};

/** Color de la etiqueta de cada decisión. */
export const READ_DECISION_TAG: Record<ReadDecision, string> = {
  opened: 'verde',
  guard: 'dorada',
  refused: 'roja',
  no_shift: 'roja',
  repeat: '',
};

export const PARCEL_STATE_LABEL: Record<ParcelState, string> = {
  waiting: 'En la guardia',
  picked_up: 'Retirado',
  returned: 'Devuelto',
  mistake: 'Anulado',
};

export const PARCEL_STATE_TAG: Record<ParcelState, string> = {
  waiting: 'dorada',
  picked_up: 'verde',
  returned: '',
  mistake: 'roja',
};

export const REQUEST_CATEGORY_LABEL: Record<RequestCategory, string> = {
  maintenance: 'Mantenimiento',
  security: 'Seguridad',
  administration: 'Administración y expensas',
  neighbors: 'Convivencia',
  other: 'Otro',
};

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  open: 'Abierto',
  in_progress: 'En curso',
  resolved: 'Resuelto',
  rejected: 'Rechazado',
};

export const REQUEST_STATUS_TAG: Record<RequestStatus, string> = {
  open: 'dorada',
  in_progress: '',
  resolved: 'verde',
  rejected: 'roja',
};

/** Resuelto o rechazado: la API ya no admite mensajes salvo que la administración lo reabra. */
export const PATROL_STATUS_LABEL: Record<PatrolStatus, string> = {
  in_progress: 'En curso',
  completed: 'Completa',
  incomplete: 'Incompleta',
};

export const PATROL_STATUS_TAG: Record<PatrolStatus, string> = {
  in_progress: 'dorada',
  completed: 'verde',
  incomplete: 'roja',
};

/** PCK7QM2XPA se lee PC K7QM 2XPA: la API acepta el código con o sin espacios. */
export function formatCheckpointCode(code: string): string {
  return `${code.slice(0, 2)} ${code.slice(2, 6)} ${code.slice(6)}`;
}

export function requestIsClosed(status: RequestStatus): boolean {
  return status === 'resolved' || status === 'rejected';
}

export function piecesText(pieces: number): string {
  return pieces === 1 ? '1 bulto' : `${pieces} bultos`;
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHhmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Horarios para elegir, de media hora en media hora: de 08:00 a 10:00 da 08:00, 08:30… 10:00. */
export function halfHourSlots(from: string, until: string): string[] {
  const slots: string[] = [];
  for (let m = toMinutes(from); m <= toMinutes(until); m += 30) slots.push(toHhmm(m));
  return slots;
}

/** Los ratos libres de un día: el horario del espacio menos lo reservado (ordenado por inicio). */
export function freeSlots(
  opensAt: string,
  closesAt: string,
  taken: { from: string; until: string }[],
): { from: string; until: string }[] {
  const free: { from: string; until: string }[] = [];
  let cursor = opensAt;
  for (const t of [...taken].sort((a, b) => a.from.localeCompare(b.from))) {
    if (t.from > cursor) free.push({ from: cursor, until: t.from });
    if (t.until > cursor) cursor = t.until;
  }
  if (closesAt > cursor) free.push({ from: cursor, until: closesAt });
  return free;
}

/** Cómo se cumplió un turno del cuadrante, en una frase y con el color de su etiqueta. */
export const LEAVE_KIND_LABEL: Record<DutyLeaveKind, string> = {
  day_off: 'Franco',
  vacation: 'Vacaciones',
  sick: 'Enfermedad',
  other: 'Licencia',
};

export function attendanceSummary(
  slot: Pick<DutySlot, 'status' | 'late' | 'lateMinutes' | 'leftEarly' | 'onDuty'> & { leave?: DutySlot['leave'] },
): {
  text: string;
  tag: '' | 'verde' | 'dorada' | 'roja';
} {
  if (slot.status === 'on_leave') return { text: slot.leave ? LEAVE_KIND_LABEL[slot.leave.kind] : 'Con licencia', tag: '' };
  if (slot.status === 'upcoming') return { text: 'Por venir', tag: '' };
  if (slot.status === 'absent') return { text: 'Faltó', tag: 'roja' };
  const parts = [slot.late ? `llegó tarde (${slot.lateMinutes} min)` : null, slot.leftEarly ? 'se fue antes' : null].filter(
    (part): part is string => part !== null,
  );
  if (parts.length === 0) return { text: slot.onDuty ? 'En el puesto' : 'Presente', tag: 'verde' };
  const text = parts.join(', ');
  return { text: text.charAt(0).toUpperCase() + text.slice(1), tag: 'dorada' };
}

/** 460 minutos se leen 7:40. */
export const hoursText = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;

/** La semana (de lunes a domingo) de un día AAAA-MM-DD. */
export function weekOf(day: string): { from: string; to: string } {
  const date = new Date(`${day}T12:00:00Z`);
  const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 86_400_000);
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  return { from: monday.toISOString().slice(0, 10), to: sunday.toISOString().slice(0, 10) };
}

export const INFRACTION_CATEGORY_LABEL: Record<InfractionCategory, string> = {
  noise: 'Ruidos molestos',
  speeding: 'Exceso de velocidad',
  pets: 'Mascotas sueltas',
  works: 'Obra fuera de horario',
  waste: 'Residuos',
  parking: 'Estacionamiento indebido',
  other: 'Otra',
};

export const INFRACTION_STATUS_LABEL: Record<InfractionStatus, string> = {
  pending: 'Pendiente',
  appealed: 'Con descargo',
  fined: 'Multa',
  warning: 'Apercibimiento',
  dismissed: 'Anulada',
};

export const INFRACTION_STATUS_TAG: Record<InfractionStatus, string> = {
  pending: 'dorada',
  appealed: 'dorada',
  fined: 'roja',
  warning: '',
  dismissed: 'verde',
};

const moneyFormat = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Un monto en pesos: $ 50.000,50. */
export const formatMoney = (amount: number) => `$ ${moneyFormat.format(amount)}`;

export const POLL_KIND_LABEL: Record<PollKind, string> = {
  per_person: 'Encuesta: vota cada residente',
  per_unit: 'Votación: un voto por UF',
};

/** Cuántos votos sacó una opción, y qué parte del total. */
export function voteShare(votes: number, total: number): string {
  const count = `${votes} ${votes === 1 ? 'voto' : 'votos'}`;
  return total === 0 ? count : `${count} (${Math.round((votes / total) * 100)} %)`;
}

/** Qué hace falta para que una opción gane. */
export const POLL_MAJORITY_LABEL: Record<PollMajority, string> = {
  plurality: 'La más votada',
  absolute: 'Más de la mitad',
  two_thirds: 'Dos tercios',
  unanimous: 'Unanimidad (todos)',
};

/** Sobre qué se cuenta la mayoría. */
export const MAJORITY_BASE_LABEL: Record<MajorityBase, string> = {
  votes: 'de los votos emitidos',
  eligible: 'de todas las UF habilitadas',
};

export const POLL_WEIGHTING_LABEL: Record<PollWeighting, string> = {
  unit: 'Un voto por UF',
  share: 'Por coeficiente de expensas de la UF',
  both: 'Por UF y por coeficiente a la vez (doble exigencia)',
  area: 'Por superficie de la UF (m²)',
};

/** Un coeficiente como se escribe acá: hasta dos decimales, con coma. */
export function formatWeight(value: number): string {
  return value.toLocaleString('es-AR', { maximumFractionDigits: 2 });
}

/** Cuánto coeficiente sacó una opción, y qué parte de lo votado. */
export function shareOfVotes(weight: number, total: number, unit = 'de coeficiente'): string {
  const share = `${formatWeight(weight)} ${unit}`;
  return total === 0 ? share : `${share} (${Math.round((weight / total) * 100)} %)`;
}

/** El saldo de una UF en palabras: lo que debe, al día o a favor. */
export function balanceText(balance: number): string {
  if (Math.abs(balance) < 0.005) return 'Al día';
  return balance > 0 ? `Debe ${formatMoney(balance)}` : `Saldo a favor ${formatMoney(-balance)}`;
}

const MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];
/** Un mes liquidado (AAAA-MM) como se lee: «Enero 2027». */
export const monthLabel = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

export const LEDGER_KIND_LABEL: Record<LedgerKind, string> = {
  fee: 'Expensa',
  fine: 'Multa',
  payment: 'Pago',
  reversal: 'Anulación',
  interest: 'Interés por mora',
  transfer: 'Pase de saldo entre UF',
  booking: 'Reserva',
  refund: 'Devolución de Mercado Pago',
};
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  transfer: 'Transferencia',
  cash: 'Efectivo',
  check: 'Cheque',
  other: 'Otro',
  mercadopago: 'Mercado Pago',
};
/** Los medios que la administración registra a mano. Mercado Pago entra solo. */
export const MANUAL_PAYMENT_METHODS: PaymentMethod[] = ['transfer', 'cash', 'check', 'other'];

/** En qué quedó un pago en línea, como lo lee el vecino al volver de pagar. */
export function onlinePaymentText(intent: Pick<PaymentIntent, 'lotCode' | 'amount' | 'provider' | 'paid'>): string {
  const amount = formatMoney(intent.amount);
  if (intent.paid) return `Tu pago de ${amount} entró a la cuenta de la UF ${intent.lotCode}.`;
  if (intent.provider === 'simulator') return `Tu pago simulado de ${amount} todavía no se aprobó.`;
  return `Mercado Pago todavía no avisó tu pago de ${amount}. Apenas lo apruebe entra solo a la cuenta de la UF ${intent.lotCode}: puede tardar unos minutos.`;
}

/**
 * Un monto escrito como en Argentina: punto para los miles y coma para los centavos («85.000»,
 * «1.234,50»). Sin coma, los puntos que separan grupos de tres son de miles; si no, es decimal.
 * Vacío da null; lo que no es un número, NaN.
 */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/\$/g, '').replace(/\s/g, '');
  if (clean === '') return null;
  if (clean.includes(',')) return Number(clean.replace(/\./g, '').replace(',', '.'));
  if (/^\d{1,3}(\.\d{3})+$/.test(clean)) return Number(clean.replace(/\./g, ''));
  return Number(clean);
}

/** Un coeficiente o un porcentaje: acepta coma o punto decimal (no lleva separador de miles). */
export function parseDecimal(text: string): number | null {
  const clean = text.replace(/[\s%]/g, '');
  if (clean === '') return null;
  return Number(clean.replace(',', '.'));
}

/** El coeficiente de expensas de una UF, como se lee. */
export const formatShare = (share: number | null) =>
  share === null ? 'Sin coeficiente' : `${share.toLocaleString('es-AR', { maximumFractionDigits: 6 })} %`;

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  pending: 'Pendiente',
  paid: 'Pagada',
  void: 'Anulada',
};
export const INVOICE_STATUS_TAG: Record<InvoiceStatus, string> = { pending: 'dorada', paid: 'verde', void: '' };
export const BILL_TO_LABEL: Record<BillTo, string> = { community: 'Al barrio', organization: 'A la organización' };

/** Cuánto se facturó en el mes, cuánto se cobró y cuánto falta. Lo anulado no cuenta. */
export function invoiceSummary(invoices: Pick<BillingInvoice, 'total' | 'status'>[]): string {
  const live = invoices.filter((i) => i.status !== 'void');
  if (live.length === 0) return 'Todavía no hay facturas de este mes.';
  const sum = (list: typeof live) => list.reduce((acc, i) => acc + i.total, 0);
  const paid = sum(live.filter((i) => i.status === 'paid'));
  const total = sum(live);
  return `${live.length} ${live.length === 1 ? 'factura' : 'facturas'} por ${formatMoney(total)}: cobrado ${formatMoney(paid)}, pendiente ${formatMoney(total - paid)}.`;
}

/**
 * Invitaciones vigentes en el orden en que rigen: primero la que empieza antes (la de hoy antes que
 * la de mañana, aunque se haya cargado después) y las permanentes al final.
 */
export function byWhenItApplies<T extends { kind: string; validFrom: string; createdAt: string }>(list: T[]): T[] {
  return [...list].sort(
    (a, b) =>
      Number(a.kind === 'permanent') - Number(b.kind === 'permanent') ||
      a.validFrom.localeCompare(b.validFrom) ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

export const PATROL_SLOT_LABEL: Record<PatrolSlot['state'], string> = {
  upcoming: 'Más tarde',
  due: 'Le toca ahora',
  missed: 'No se hizo',
  in_progress: 'En curso',
  done: 'Hecha',
};
export const PATROL_SLOT_TAG: Record<PatrolSlot['state'], string> = {
  upcoming: '',
  due: 'dorada',
  missed: 'roja',
  in_progress: 'dorada',
  done: 'verde',
};

/** Tareas de un tercero del padrón, en el orden en que se ofrecen. La API acepta las mismas claves. */
export const TRADES = [
  'domestic_service',
  'caregiver',
  'babysitter',
  'cook',
  'gardener',
  'pool_maintenance',
  'bricklayer',
  'builder',
  'painter',
  'plumber',
  'gas_fitter',
  'electrician',
  'carpenter',
  'blacksmith',
  'locksmith',
  'roofer',
  'air_conditioning',
  'pest_control',
  'cleaning',
  'driver',
  'taxi',
  'delivery',
  'courier',
  'moving',
  'freight',
  'supplier',
  'technician',
  'internet_tv',
  'teacher',
  'personal_trainer',
  'health',
  'veterinarian',
  'dog_walker',
  'security',
  'architect',
  'other',
] as const;
export const TRADE_LABEL: Record<(typeof TRADES)[number], string> = {
  domestic_service: 'Servicio doméstico',
  caregiver: 'Cuidado de personas',
  babysitter: 'Niñera',
  cook: 'Cocina',
  gardener: 'Jardinería',
  pool_maintenance: 'Mantenimiento de pileta',
  bricklayer: 'Albañilería',
  builder: 'Construcción',
  painter: 'Pintura',
  plumber: 'Plomería',
  gas_fitter: 'Gasista',
  electrician: 'Electricidad',
  carpenter: 'Carpintería',
  blacksmith: 'Herrería',
  locksmith: 'Cerrajería',
  roofer: 'Techos',
  air_conditioning: 'Aire acondicionado',
  pest_control: 'Fumigación',
  cleaning: 'Limpieza',
  driver: 'Chofer',
  taxi: 'Remís o taxi',
  delivery: 'Delivery',
  courier: 'Mensajería',
  moving: 'Mudanzas',
  freight: 'Fletes',
  supplier: 'Proveedor en general',
  technician: 'Service técnico',
  internet_tv: 'Internet y cable',
  teacher: 'Clases particulares',
  personal_trainer: 'Profesor de deportes',
  health: 'Salud (enfermería, kinesiología)',
  veterinarian: 'Veterinaria',
  dog_walker: 'Paseador de perros',
  security: 'Seguridad privada',
  architect: 'Arquitectura y dirección de obra',
  other: 'Otra tarea',
};

/** Semáforo de comportamiento. */
export const RATING_LABEL: Record<'good' | 'fair' | 'bad', string> = { good: 'Bien', fair: 'Regular', bad: 'Mal' };
export const RATING_TAG: Record<'good' | 'fair' | 'bad', string> = { good: 'verde', fair: 'dorada', bad: 'roja' };

export const PAPER_LABEL: Record<'background_check' | 'driver_license' | 'monotributo', string> = {
  background_check: 'Certificado de antecedentes',
  driver_license: 'Licencia de conducir',
  monotributo: 'Monotributo',
};

/** CUIT con sus guiones: 20-12345678-9. */
export const formatTaxId = (taxId: string) => `${taxId.slice(0, 2)}-${taxId.slice(2, 10)}-${taxId.slice(10)}`;

/** Tipos de documento del barrio. */
export const DOCUMENT_CATEGORY_LABEL: Record<string, string> = {
  rules: 'Reglamento',
  form: 'Formulario',
  meeting_minutes: 'Acta de asamblea',
  other: 'Otro',
};

/** Para quién es cada documento del barrio. */
export const DOCUMENT_AUDIENCE_LABEL: Record<string, string> = {
  all: 'Para todos',
  residents: 'Para los vecinos',
  staff: 'Para el personal y la guardia',
};
