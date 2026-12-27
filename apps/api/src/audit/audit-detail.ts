import { ACTION_LABEL } from '../authz/action-labels';
import { Action } from '../authz/permissions';
import { Tx } from '../db/database';
import { TIME_ZONE } from '../guard/guard-data';

/** Lo que una referencia de la auditoría nombra: se lee de la base dentro del barrio. */
type Ref = 'lot' | 'person' | 'user' | 'post' | 'gate' | 'device' | 'amenity' | 'poll' | 'sector' | 'checkpoint' | 'route';

interface KeySpec {
  label: string;
  ref?: Ref;
  /** Valores de una lista cerrada, que se dicen con `VALUE_LABEL`. */
  enumerated?: boolean;
  as?: 'money' | 'fields' | 'filters' | 'report' | 'month' | 'actions';
  /** Resumen de una planilla del padrón: cuántos eran nuevos y cuántos ya estaban. */
  tally?: 'f' | 'm';
}

const ref = (label: string, to: Ref): KeySpec => ({ label, ref: to });
const plain = (label: string): KeySpec => ({ label });
const enumerated = (label: string): KeySpec => ({ label, enumerated: true });
const money = (label: string): KeySpec => ({ label, as: 'money' });

/**
 * Cada dato que la API guarda en el detalle de la auditoría, con su nombre en castellano. Lo que
 * es `null` es un número interno: no se muestra, porque la descripción de la acción ya dice qué
 * fue. Una prueba recorre `src` y falla si un dato nuevo no está acá.
 */
export const DETAIL_KEYS: Record<string, KeySpec | null> = {
  // Referencias que se leen con su nombre.
  lotId: ref('UF', 'lot'),
  personId: ref('Persona', 'person'),
  headPersonId: ref('Grupo familiar de', 'person'),
  allowed: plain('Habilitado'),
  attachment: plain('Adjunto'),
  duplicateId: ref('Persona duplicada', 'person'),
  answeredByPersonId: ref('Respondió', 'person'),
  calledByPersonId: ref('Avisó por teléfono', 'person'),
  // Invitación con la que llegó el acompañante: el detalle ya nombra al acompañante y la UF.
  companionOf: null,
  userId: ref('Cuenta', 'user'),
  assignedUserId: ref('Lo atiende', 'user'),
  guardId: ref('Guardia', 'user'),
  guardPostId: ref('Puesto', 'post'),
  gateId: ref('Acceso', 'gate'),
  deviceId: ref('Equipo', 'device'),
  relayDeviceId: ref('Relé de barrera', 'device'),
  amenityId: ref('Espacio', 'amenity'),
  sectorId: ref('Sector', 'sector'),
  pollId: ref('Encuesta o votación', 'poll'),
  checkpointId: ref('Punto', 'checkpoint'),
  routeId: ref('Recorrido', 'route'),
  // Números internos.
  absorbedId: null,
  authorizationId: null,
  blockId: null,
  sectorBlockId: null,
  bookingId: null,
  consultationRequestId: null,
  correctsMovementId: null,
  emergencyId: null,
  entryId: null,
  reportId: null,
  eventGuestId: null,
  eventId: null,
  fromShiftId: null,
  guestId: null,
  infractionId: null,
  intentId: null,
  invoiceId: null,
  documentId: null,
  // Lectura del equipo que la guardia completó («Asistir»): el detalle ya nombra el equipo.
  deviceReadId: null,
  parcelId: null,
  patrolId: null,
  periodId: null,
  requestId: null,
  reversalId: null,
  shiftId: null,
  slotId: null,
  timeFrom: plain('Llega desde'),
  timeUntil: plain('Llega hasta'),
  stayMinutes: plain('Permanencia máxima (minutos)'),
  replacedSlotId: null,
  leaveId: null,
  replacedUserId: ref('Reemplaza a', 'user'),
  fromDate: plain('Desde el día'),
  toDate: plain('Hasta el día'),
  vehicleId: null,
  workId: null,
  workerId: null,
  // Datos que se leen tal cual o con su formato.
  advanceDays: plain('Días de anticipación'),
  absorbedCode: plain('UF unida'),
  amount: money('Monto'),
  insurer: plain('Aseguradora'),
  authorizations: plain('Invitaciones'),
  balance: money('Saldo que pasó'),
  basis: enumerated('Por qué entró'),
  blocks: plain('Bloqueos'),
  bookings: plain('Reservas'),
  brand: enumerated('Marca'),
  byAdministration: plain('Lo hizo la administración'),
  keptCharge: plain('Canceló tarde: el cargo quedó'),
  partial: plain('Pagó una parte del saldo'),
  curfewTime: plain('Toque de queda propio'),
  freeCancelHours: plain('Horas para cancelar sin cargo'),
  lateCancelPercent: plain('Porcentaje por cancelar tarde'),
  keptPercent: plain('Porcentaje que se cobró'),
  category: enumerated('Tipo'),
  changed: { label: 'Qué cambió', as: 'fields' },
  closesAt: plain('Cierra'),
  code: plain('UF'),
  previousCode: plain('Antes era la UF'),
  created: plain('Nuevos'),
  weeks: plain('Semanas'),
  skipped: plain('Salteados'),
  date: plain('Fecha'),
  decision: enumerated('Qué decidió'),
  channel: plain('Barrera (canal del relé)'),
  channelNames: plain('Barreras del relé'),
  relayChannel: plain('Canal del relé'),
  description: plain('Descripción'),
  direction: enumerated('Sentido'),
  documentNumber: plain('Documento'),
  entries: plain('Ingresos'),
  eventGuests: plain('Invitados del evento'),
  exits: plain('Egresos'),
  failedAttempts: plain('Intentos fallidos'),
  fields: { label: 'Qué cambió', as: 'fields' },
  filters: { label: 'Filtros', as: 'filters' },
  fineAmount: money('Multa'),
  from: plain('Desde'),
  fullName: plain('Nombre'),
  guestName: plain('Invitado'),
  guests: plain('Invitados'),
  inside: plain('Adentro al cerrar'),
  insuranceUntil: plain('Seguro hasta'),
  kind: enumerated('Tipo'),
  links: { label: 'Vínculos', tally: 'm' },
  logbookEntries: plain('Novedades'),
  lots: { label: 'UF', tally: 'f' },
  maxHours: plain('Horas por reserva'),
  maxUpcomingPerLot: plain('Reservas por UF'),
  requiresApproval: plain('Pide aprobación'),
  waitlistId: null,
  method: enumerated('Cómo se registró'),
  minutes: plain('Minutos'),
  missing: plain('Puntos sin marcar'),
  name: plain('Nombre'),
  offline: plain('Sin conexión'),
  opensAt: plain('Abre'),
  outcome: enumerated('Resultado'),
  paidOn: plain('Pagada el'),
  paymentId: plain('Pago de Mercado Pago'),
  period: { label: 'Mes', as: 'month' },
  persons: { label: 'Personas', tally: 'f' },
  pets: plain('Mascotas'),
  photos: plain('Fotos'),
  pieces: plain('Bultos'),
  plan: enumerated('Plan'),
  plate: plain('Patente'),
  pricePerUnit: money('Precio por UF'),
  price: money('Precio por reserva'),
  provider: enumerated('Medio de pago'),
  quorumPercent: plain('Quórum (%)'),
  reason: plain('Motivo'),
  rejections: plain('Rechazos'),
  report: { label: 'Reporte', as: 'report' },
  reviewFlags: enumerated('Para revisar'),
  role: enumerated('Rol'),
  roles: enumerated('Roles'),
  granted: { label: 'Le da además', as: 'actions' },
  revoked: { label: 'Le saca', as: 'actions' },
  rows: plain('Filas'),
  setupFee: money('Puesta en marcha'),
  simulated: plain('Simulado'),
  signed: plain('Con firma'),
  status: enumerated('Estado'),
  tagNumber: plain('Número de TAG'),
  to: plain('Hasta'),
  total: money('Total'),
  units: plain('UF'),
  byShare: null,
  interest: money('Interés por mora'),
  lateInterestPercent: plain('Interés por mora (%)'),
  lateInterestMode: enumerated('Cómo se cuenta el interés'),
  until: plain('Hasta'),
  validFrom: plain('Desde'),
  validUntil: plain('Hasta'),
  issuedOn: plain('Emitido el'),
  rating: enumerated('Comportamiento'),
  value: plain('Lectura'),
  vehicles: { label: 'Vehículos', tally: 'm' },
  movedPhoto: plain('Pasó la foto'),
  movedAccount: plain('Pasó la cuenta del portal'),
  voided: plain('Anulado'),
  weighting: enumerated('Cómo se cuenta cada voto'),
  majority: enumerated('Mayoría para ganar'),
  majorityBase: enumerated('La mayoría se cuenta sobre'),
  workers: plain('Obreros'),
  host: plain('IP o nombre del equipo'),
  port: plain('Puerto'),
  username: plain('Usuario del equipo'),
  model: plain('Modelo'),
  facesLoaded: plain('Fotos cargadas'),
  audience: plain('Quiénes entran'),
  days: plain('Días'),
  replaced: plain('Reemplazó la foto anterior'),
  replacedLogo: plain('Reemplazó el logo anterior'),
  own: plain('Lo hizo la propia persona desde el portal'),
  facesRemoved: plain('Fotos quitadas'),
  serialNumber: plain('Número de serie'),
  passwordChanged: plain('Cambió la clave del equipo'),
};

/** Nombres de los campos que una corrección cambió, además de los que ya son datos del detalle. */
const FIELD_LABEL: Record<string, string> = {
  code: 'Número de UF',
  block: 'Manzana',
  birthDate: 'Fecha de nacimiento',
  phone: 'Teléfono',
  arrival: 'Cómo llega',
  vehicle: 'Vehículo',
  email: 'Correo',
  curfewTime: 'Toque de queda propio',
  areaM2: 'Superficie',
  model: 'Modelo',
  color: 'Color',
  brandColor: 'Color principal',
  accentColor: 'Color de acento',
  loginSlug: 'Dirección de ingreso',
  kind: 'Tipo',
  address: 'Dirección',
  guardPhone: 'Teléfono de la guardia',
  species: 'Especie',
  notes: 'Observaciones',
  weekdays: 'Días de trabajo',
  timeFrom: 'Hora de entrada',
  timeUntil: 'Hora de salida',
  managerName: 'Responsable',
  managerPhone: 'Teléfono del responsable',
  person: 'Persona buscada',
  lot: 'UF',
  validUntil: 'Hasta',
  brand: 'Marca',
  trade: 'Tarea',
  company: 'Empresa',
  taxId: 'CUIT',
};

/** Reglas de acceso del barrio, como las nombra la pantalla Reglas, con su unidad. */
const RULE_LABEL: Record<string, string> = {
  consultationTimeoutSeconds: 'Espera antes de llamar por teléfono (segundos)',
  invitationMarginHours: 'Margen de una invitación con fecha (horas)',
  maxInvitationDays: 'Largo máximo de una invitación por varios días (días)',
  deliveryStayMinutes: 'Permanencia máxima de un delivery (minutos)',
  serviceStayMinutes: 'Permanencia máxima de un servicio (minutos)',
  consultationAnswerMinutes: 'Tiempo para responder la consulta (minutos)',
  approvalValidMinutes: 'Validez de una aprobación (minutos)',
  eventEarlyEntryMinutes: 'Entrada a un evento antes de que empiece (minutos)',
  rejectionHours: 'Cuánto dura un rechazo (horas)',
  parcelHistoryDays: 'Paquetes retirados a la vista del vecino (días)',
  insuranceNoticeDays: 'Aviso de un seguro por vencer (días)',
  movementPhotoDays: 'Fotos del puesto guardadas (días)',
  fine_noise: 'Multa por ruidos molestos ($)',
  fine_speeding: 'Multa por exceso de velocidad ($)',
  fine_pets: 'Multa por mascotas sueltas ($)',
  fine_works: 'Multa por obra fuera de horario ($)',
  fine_waste: 'Multa por residuos ($)',
  fine_parking: 'Multa por estacionamiento indebido ($)',
  fine_other: 'Multa por otras infracciones ($)',
  deadline_maintenance: 'Plazo de respuesta de mantenimiento (horas)',
  deadline_security: 'Plazo de respuesta de seguridad (horas)',
  deadline_administration: 'Plazo de respuesta de administración (horas)',
  deadline_neighbors: 'Plazo de respuesta de convivencia (horas)',
  deadline_other: 'Plazo de respuesta de otros pedidos (horas)',
  curfewVisit: 'Toque de queda de las visitas',
  curfewDelivery: 'Toque de queda de los delivery',
  curfewService: 'Toque de queda de los servicios',
  curfewProvider: 'Toque de queda de los proveedores',
  curfewEmployee: 'Toque de queda de los empleados de las UF',
};
const RULE_ORDER = Object.keys(RULE_LABEL);

/** «Espera antes de llamar por teléfono (segundos): de 60 a 90», en el orden de la pantalla. */
function changesText(value: Record<string, unknown>): string | null {
  const parts = Object.entries(value)
    .filter(([, change]) => isObject(change) && 'from' in change && 'to' in change)
    .sort(([a], [b]) => rulePlace(a) - rulePlace(b) || a.localeCompare(b))
    .map(([key, change]) => {
      const { from, to } = change as { from: unknown; to: unknown };
      return `${RULE_LABEL[key] ?? fieldLabel(key)}: de ${text(from, undefined) ?? 'nada'} a ${text(to, undefined) ?? 'nada'}`;
    });
  return parts.length > 0 ? parts.join(' · ') : null;
}

function rulePlace(key: string): number {
  const place = RULE_ORDER.indexOf(key);
  return place === -1 ? RULE_ORDER.length : place;
}

const REPORT_LABEL: Record<string, string> = {
  movements: 'Movimientos',
  rejections: 'Rechazos',
  overstays: 'Permanencias excedidas',
  totals: 'Totales',
  attendance: 'Presentismo',
  billing: 'Facturación',
  fees: 'Saldos de expensas',
  inside: 'Adentro ahora',
  curfew: 'Toque de queda',
};

/** Valores de las listas cerradas, dichos como en las pantallas. */
const VALUE_LABEL: Record<string, string> = {
  monthly: 'De una vez sobre lo vencido',
  daily: 'Por día de atraso',
  // Planes de SurPass.
  accesos: 'Accesos',
  guardia: 'Accesos y guardia',
  completo: 'Completo',
  // Ficha de terceros.
  good: 'Bien',
  fair: 'Regular',
  bad: 'Mal',
  background_check: 'Certificado de antecedentes',
  driver_license: 'Licencia de conducir',
  monotributo: 'Monotributo',
  // Documentos del barrio.
  rules: 'Reglamento',
  form: 'Formulario',
  meeting_minutes: 'Acta de asamblea',
  // Tipos de ingreso, vínculos y roles.
  resident: 'Residente',
  visit: 'Visita',
  delivery: 'Delivery',
  service: 'Servicio',
  employee: 'Empleado',
  provider: 'Proveedor',
  owner: 'Propietario',
  cohabitant: 'Conviviente',
  tenant: 'Inquilino',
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
  // Movimientos.
  entry: 'Ingreso',
  exit: 'Egreso',
  manual: 'A mano',
  dni_scan: 'Lectura del DNI',
  qr: 'Código QR',
  registry: 'Figura en el padrón',
  authorization: 'Invitación',
  work: 'Obra',
  event: 'Evento',
  phone: 'Consulta por teléfono',
  consultation: 'Consulta a la UF',
  override: 'Autorizó un supervisor',
  offline_blocked: 'Tenía prohibido el ingreso',
  offline_unverified: 'No se pudo verificar',
  document_mismatch: 'El documento no coincide',
  // Respuestas y resultados.
  approved: 'Aprobada',
  rejected: 'Rechazada',
  attended: 'Atendida',
  false_alarm: 'Falsa alarma',
  cancelled: 'Cancelada',
  returned: 'Devuelto',
  mistake: 'Cargado por error',
  fined: 'Multa',
  warning: 'Apercibimiento',
  dismissed: 'Anulada',
  open: 'Abierto',
  in_progress: 'En curso',
  // Cómo terminó una ronda.
  completed: 'Completa',
  incomplete: 'Incompleta',
  resolved: 'Resuelto',
  // Equipos y lecturas.
  plate_camera: 'Cámara de patentes',
  face_terminal: 'Terminal facial',
  tag_reader: 'Lector de TAG',
  zkteco: 'ZKTeco',
  dahua: 'Dahua',
  hikvision: 'Hikvision',
  shelly: 'Shelly',
  barrier_relay: 'Relé de barrera',
  opened: 'Abrió la barrera',
  refused: 'No abrió: tiene prohibido el ingreso',
  no_shift: 'No abrió: no había guardia de turno',
  repeat: 'Lectura repetida',
  // Otros.
  barrio: 'Barrio',
  country: 'Country',
  club: 'Club',
  medical: 'Emergencia médica',
  security: 'Seguridad',
  fire: 'Incendio',
  other: 'Otra',
  day_off: 'Franco',
  vacation: 'Vacaciones',
  sick: 'Enfermedad',
  general: 'General',
  incident: 'Incidente',
  handover: 'Traspaso de turno',
  per_person: 'Encuesta (una vez por persona)',
  per_unit: 'Votación (una vez por UF)',
  unit: 'Un voto por UF',
  share: 'Por coeficiente de la UF',
  both: 'Por UF y por coeficiente a la vez',
  area: 'Por superficie de la UF',
  plurality: 'La más votada',
  absolute: 'Más de la mitad',
  two_thirds: 'Dos tercios',
  unanimous: 'Unanimidad',
  eligible: 'Todas las UF habilitadas',
  votes: 'Los votos emitidos',
  single: 'Un día',
  range: 'Varios días',
  permanent: 'Permanente',
  mercadopago: 'Mercado Pago',
  community: 'Barrio',
  organization: 'Organización',
};

export interface Fact {
  label: string;
  value: string;
}

/** Nombres leídos de la base para las referencias de una página de auditoría. */
export type Names = Partial<Record<Ref, Map<string, string>>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_SQL: Record<Ref, string> = {
  lot: 'select id::text, code as name from lots where id = any($1::uuid[])',
  person: 'select id::text, full_name as name from persons where id = any($1::uuid[])',
  user: 'select id::text, full_name as name from users where id = any($1::uuid[])',
  post: 'select id::text, name from guard_posts where id = any($1::uuid[])',
  gate: 'select id::text, name from gates where id = any($1::uuid[])',
  device: 'select id::text, name from devices where id = any($1::uuid[])',
  amenity: 'select id::text, name from amenities where id = any($1::uuid[])',
  poll: 'select id::text, title as name from polls where id = any($1::uuid[])',
  sector: 'select id::text, name from sectors where id = any($1::uuid[])',
  checkpoint: 'select id::text, name from checkpoints where id = any($1::uuid[])',
  route: 'select id::text, name from patrol_routes where id = any($1::uuid[])',
};

/** Lee de una vez los nombres de todo lo que nombran los detalles. Dentro de un barrio, solo los suyos. */
export async function namesFor(tx: Tx, details: Record<string, unknown>[]): Promise<Names> {
  const wanted = new Map<Ref, Set<string>>();
  const collect = (detail: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(detail)) {
      const spec = DETAIL_KEYS[key];
      if (spec?.as === 'filters' && isObject(value)) collect(value);
      if (spec?.ref && typeof value === 'string' && UUID.test(value)) {
        if (!wanted.has(spec.ref)) wanted.set(spec.ref, new Set());
        wanted.get(spec.ref)!.add(value);
      }
    }
  };
  details.forEach(collect);
  const names: Names = {};
  for (const [kind, ids] of wanted) {
    const { rows } = await tx.query<{ id: string; name: string }>(REF_SQL[kind], [[...ids]]);
    names[kind] = new Map(rows.map((row) => [row.id, row.name]));
  }
  return names;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const dateTime = new Intl.DateTimeFormat('es-AR', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function text(value: unknown, spec: KeySpec | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'number') {
    if (spec?.as === 'money') {
      return `$ ${value.toLocaleString('es-AR', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;
    }
    return value.toLocaleString('es-AR');
  }
  if (typeof value !== 'string') return null;
  if (spec?.as === 'report') return REPORT_LABEL[value] ?? value;
  if (spec?.as === 'month' && /^\d{4}-\d{2}$/.test(value)) return `${value.slice(5, 7)}/${value.slice(0, 4)}`;
  if (spec?.enumerated) return VALUE_LABEL[value] ?? value;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(Date.parse(value))) {
    return dateTime.format(new Date(value)).replace(',', '');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
  return value;
}

/** «2 nuevas, 1 ya estaba». */
function tallyText(value: Record<string, unknown>, gender: 'f' | 'm'): string | null {
  const created = Number(value.created);
  const existing = Number(value.existing);
  if (!Number.isFinite(created) || !Number.isFinite(existing)) return null;
  const fresh = `${created} ${gender === 'f' ? 'nueva' : 'nuevo'}${created === 1 ? '' : 's'}`;
  return `${fresh}, ${existing} ya ${existing === 1 ? 'estaba' : 'estaban'}`;
}

const fieldLabel = (field: string) => FIELD_LABEL[field] ?? DETAIL_KEYS[field]?.label ?? field;

function factOf(key: string, value: unknown, names: Names): Fact | null {
  const spec = DETAIL_KEYS[key];
  if (spec === null) return null;
  const label = spec?.label ?? key;
  if (spec?.ref) {
    const name = typeof value === 'string' ? names[spec.ref]?.get(value) : undefined;
    return name ? { label, value: name } : null;
  }
  if (spec?.as === 'actions' && Array.isArray(value)) {
    // Una lista vacía también se dice: quedó como de fábrica.
    const actions = value.map((a) => ACTION_LABEL[a as Action] ?? String(a));
    return { label, value: actions.length > 0 ? actions.join(', ') : 'Nada' };
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => (spec?.as === 'fields' && typeof item === 'string' ? fieldLabel(item) : text(item, spec)))
      .filter((item): item is string => Boolean(item));
    return items.length > 0 ? { label, value: items.join(', ') } : null;
  }
  if (isObject(value)) {
    if (spec?.tally) {
      const tally = tallyText(value, spec.tally);
      return tally ? { label, value: tally } : null;
    }
    if (spec?.as === 'fields') {
      const changes = changesText(value);
      return changes ? { label, value: changes } : null;
    }
    const parts = Object.entries(value)
      .map(([inner, innerValue]) => {
        const fact = factOf(inner, innerValue, names);
        return fact ? `${FIELD_LABEL[inner] ?? fact.label}: ${fact.value}` : null;
      })
      .filter((part): part is string => part !== null);
    return parts.length > 0 ? { label, value: parts.join(' · ') } : null;
  }
  const shown = text(value, spec);
  return shown === null ? null : { label, value: shown };
}

/**
 * En qué orden se leen los datos: la base no guarda el orden en que se escribieron. Primero lo que
 * se nombra (UF, persona), después quién y qué, y al final el resto, como está en `DETAIL_KEYS`.
 */
const FIRST = [
  'fullName',
  'name',
  'documentNumber',
  'plate',
  'code',
  'previousCode',
  'category',
  'kind',
  'role',
  'roles',
  'reason',
  'report',
  'from',
  'to',
  'validFrom',
  'validUntil',
  'until',
  'lots',
  'persons',
  'links',
  'vehicles',
];
const DECLARED = Object.keys(DETAIL_KEYS);
function rank(key: string): number {
  if (DETAIL_KEYS[key]?.ref) return DECLARED.indexOf(key);
  if (FIRST.includes(key)) return 1_000 + FIRST.indexOf(key);
  return key in DETAIL_KEYS ? 2_000 + DECLARED.indexOf(key) : 10_000;
}

/** El detalle de una entrada, dicho para quien administra: dato y valor, sin números internos. */
export function describeDetail(detail: Record<string, unknown>, names: Names): Fact[] {
  return Object.entries(detail)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, value]) => factOf(key, value, names))
    .filter((fact): fact is Fact => fact !== null);
}
