import { Tx } from '../db/database';
import { effectivePerson } from '../registry/person-merge';
import { RESIDENT_KINDS, isEffective, isOpenStay, linkIsCurrent, orderByKind } from '../guard/guard-data';
import { readAccessRules } from '../platform/access-rules';
import { AuthorizationRules, AuthorizationState, authorizationState } from './validity';

export interface AuthorizationRow {
  id: string;
  lotId: string;
  lotCode: string;
  kind: 'single' | 'range' | 'permanent';
  category: string;
  guestName: string;
  guestDocument: string | null;
  /** Datos que completa el invitado en su página: los que la guardia tendría que pedirle. */
  guestBirthDate: string | null;
  guestPhone: string | null;
  /** foot: llega a pie. vehicle: en vehículo, con patente y marca, modelo y color. */
  arrival: 'foot' | 'vehicle' | null;
  plate: string | null;
  vehicle: string | null;
  companions: number;
  notes: string | null;
  validFrom: string;
  validUntil: string | null;
  weekdays: number[] | null;
  timeFrom: string | null;
  timeUntil: string | null;
  maxUses: number | null;
  /** Permanencia máxima propia de un delivery o servicio anunciado por horas. */
  stayMinutes: number | null;
  createdByUserId: string;
  createdByPersonId: string | null;
  createdByName: string;
  /**
   * portal: la hizo el vecino. guard_phone: la cargó la guardia porque el vecino avisó por teléfono.
   * guard_companion: la generó la guardia para un acompañante que llegó sin invitación propia.
   */
  channel: 'portal' | 'guard_phone' | 'guard_companion';
  /** Invitación con la que llegó, cuando es la de un acompañante. */
  companionOf: { authorizationId: string; guestName: string } | null;
  createdAt: Date;
  revokedAt: Date | null;
  /** Motivo, cuando la anuló la administración o el jefe de seguridad, y quién la anuló. */
  revokeReason: string | null;
  revokedByName: string | null;
  /** Hora propia de toque de queda que le puso la administración. */
  curfewTime: string | null;
  /** Quien la creó sigue siendo residente vigente de la UF. */
  hostCurrent: boolean;
  /** Ingresos vigentes que ya permitió. Un ingreso anulado por el supervisor no cuenta. */
  uses: number;
  lastEntryAt: Date | null;
  /** Ingreso con esta autorización que todavía no tiene salida. */
  inside: { entryId: string; since: string } | null;
  credentialId: string;
}

/**
 * Una autorización vale mientras quien la creó siga siendo residente vigente de la UF. Si lo
 * quitan del padrón o se le vence el alquiler, sus invitaciones dejan de servir sin que nadie
 * tenga que anularlas una por una.
 */
export const hostIsCurrent = (a: string) => `(
  ${a}.created_by_person_id is null or exists (
    select 1 from lot_links k
     where k.person_id = ${effectivePerson(`${a}.created_by_person_id`)} and k.lot_id = ${a}.lot_id
       and k.kind in (${RESIDENT_KINDS.map((kind) => `'${kind}'`).join(', ')}) and ${linkIsCurrent('k')}))`;

export const AUTHORIZATION_SELECT = `
  select a.id, a.lot_id as "lotId", l.code as "lotCode", a.kind, a.category,
         a.guest_name as "guestName", a.guest_document as "guestDocument",
         to_char(a.guest_birth_date, 'YYYY-MM-DD') as "guestBirthDate", a.guest_phone as "guestPhone",
         a.guest_arrival as arrival, a.plate, a.vehicle, a.companions, a.notes,
         to_char(a.valid_from, 'YYYY-MM-DD') as "validFrom", to_char(a.valid_until, 'YYYY-MM-DD') as "validUntil",
         a.weekdays, to_char(a.time_from, 'HH24:MI') as "timeFrom", to_char(a.time_until, 'HH24:MI') as "timeUntil",
         a.max_uses as "maxUses", a.stay_minutes as "stayMinutes", a.created_by_user_id as "createdByUserId",
         a.created_by_person_id as "createdByPersonId", a.created_by_name as "createdByName",
         a.channel, (select json_build_object('authorizationId', o.id, 'guestName', o.guest_name)
                       from authorizations o where o.id = a.companion_of) as "companionOf",
         a.created_at as "createdAt", a.revoked_at as "revokedAt", ${hostIsCurrent('a')} as "hostCurrent",
         a.revoke_reason as "revokeReason", (select u.full_name from users u where u.id = a.revoked_by_user_id) as "revokedByName",
         to_char(a.curfew_time, 'HH24:MI') as "curfewTime",
         (select count(*)::int from movements m
           where m.authorization_id = a.id and m.direction = 'entry' and ${isEffective('m')}) as uses,
         (select max(m.occurred_at) from movements m
           where m.authorization_id = a.id and m.direction = 'entry' and ${isEffective('m')}) as "lastEntryAt",
         (select json_build_object('entryId', m.id, 'since', m.occurred_at) from movements m
           where m.authorization_id = a.id and ${isOpenStay('m')}
           order by m.occurred_at desc limit 1) as inside,
         (select c.id from credentials c where c.authorization_id = a.id order by c.created_at, c.id limit 1) as "credentialId"
    from authorizations a
    join lots l on l.id = a.lot_id`;

export interface CommunityRules {
  marginHours: number;
  maxRangeDays: number;
}

/** Reglas de invitaciones del barrio: las de fábrica, salvo lo que el barrio haya configurado. */
export async function communityRules(tx: Tx, communityId: string): Promise<CommunityRules> {
  const rules = await readAccessRules(tx, communityId);
  return { marginHours: rules.invitationMarginHours, maxRangeDays: rules.maxInvitationDays };
}

export const rulesOf = (row: AuthorizationRow): AuthorizationRules => ({
  kind: row.kind,
  validFrom: row.validFrom,
  validUntil: row.validUntil,
  weekdays: row.weekdays,
  timeFrom: row.timeFrom,
  timeUntil: row.timeUntil,
  maxUses: row.maxUses,
  revoked: row.revokedAt !== null || !row.hostCurrent,
});

export const stateOf = (row: AuthorizationRow, rules: CommunityRules, now: Date = new Date()): AuthorizationState =>
  authorizationState(rulesOf(row), row.uses, now, rules.marginHours);

/** Datos del invitado que la página pide antes de entregar el código, en el orden del formulario. */
export type GuestField = 'fullName' | 'documentNumber' | 'birthDate' | 'phone' | 'arrival' | 'plate' | 'vehicle';

/** Nombre y apellido: al menos dos palabras. */
export const isFullName = (name: string) => name.trim().split(/\s+/).length >= 2;

/** Lo que todavía le falta completar al invitado para recibir el código. */
export function missingGuestFields(row: Pick<AuthorizationRow, 'guestName' | 'guestDocument' | 'guestBirthDate' | 'guestPhone' | 'arrival' | 'plate' | 'vehicle'>): GuestField[] {
  const missing: GuestField[] = [];
  if (!isFullName(row.guestName)) missing.push('fullName');
  if (row.guestDocument === null) missing.push('documentNumber');
  if (row.guestBirthDate === null) missing.push('birthDate');
  if (row.guestPhone === null) missing.push('phone');
  if (row.arrival === null) missing.push('arrival');
  if (row.arrival === 'vehicle' && row.plate === null) missing.push('plate');
  if (row.arrival === 'vehicle' && row.vehicle === null) missing.push('vehicle');
  return missing;
}

/** Estados en los que la autorización todavía puede servir para entrar, ahora o más adelante. */
export const LIVE_STATES: readonly AuthorizationState[] = ['valid', 'upcoming', 'out_of_schedule'];

/** La autorización como la ve la guardia al buscar. */
export const toGuardView = (row: AuthorizationRow, state: AuthorizationState) => ({
  authorizationId: row.id,
  lotId: row.lotId,
  lotCode: row.lotCode,
  kind: row.kind,
  category: row.category,
  guestName: row.guestName,
  guestDocument: row.guestDocument,
  guestBirthDate: row.guestBirthDate,
  guestPhone: row.guestPhone,
  arrival: row.arrival,
  plate: row.plate,
  vehicle: row.vehicle,
  companions: row.companions,
  notes: row.notes,
  validFrom: row.validFrom,
  validUntil: row.validUntil,
  weekdays: row.weekdays,
  timeFrom: row.timeFrom,
  timeUntil: row.timeUntil,
  stayMinutes: row.stayMinutes,
  invitedBy: row.createdByName,
  channel: row.channel,
  companionOf: row.companionOf,
  state,
  inside: row.inside,
});

export interface ResidentLink {
  personId: string;
  fullName: string;
  /** Vínculo vigente más fuerte con el lote: owner, cohabitant o tenant. */
  kind: string;
  /** Crea autorizaciones permanentes: es propietario, o un familiar que el propietario habilitó. */
  mayAuthorizePermanent: boolean;
}

/**
 * Si el vínculo `k` crea autorizaciones permanentes: el del propietario, o el de un conviviente
 * habilitado del grupo de un propietario (el inquilino no las crea, así que tampoco las habilita).
 */
export const permanentGrant = (k: string) =>
  `(${k}.kind = 'owner' or (${k}.may_authorize_permanent and exists (
     select 1 from lot_links grant_head where grant_head.id = ${k}.household_link_id and grant_head.kind = 'owner')))`;

/** Vínculo de residencia vigente del usuario con la UF, o null si no es residente de esa UF. */
export async function residentLink(tx: Tx, userId: string, lotId: string): Promise<ResidentLink | null> {
  const { rows } = await tx.query<ResidentLink>(
    `select p.id as "personId", p.full_name as "fullName", k.kind,
            ${permanentGrant('k')} as "mayAuthorizePermanent"
       from persons p join lot_links k on k.person_id = p.id
      where p.user_id = $1 and k.lot_id = $2 and k.kind = any($3::text[]) and ${linkIsCurrent('k')}
      order by ${orderByKind('k')} limit 1`,
    [userId, lotId, RESIDENT_KINDS],
  );
  return rows[0] ?? null;
}
