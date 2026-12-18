import { Tx } from '../db/database';
import { RESIDENT_KINDS, isEffective, isOpenStay, linkIsCurrent, orderByKind } from '../guard/guard-data';
import { AuthorizationRules, AuthorizationState, authorizationState } from './validity';

/** Margen de fábrica, en horas, antes y después de una invitación con fecha. */
const DEFAULT_MARGIN_HOURS = 3;
/** Máximo de fábrica, en días, de una invitación por rango. */
const DEFAULT_MAX_RANGE_DAYS = 30;

export interface AuthorizationRow {
  id: string;
  lotId: string;
  lotCode: string;
  kind: 'single' | 'range' | 'permanent';
  category: string;
  guestName: string;
  guestDocument: string | null;
  plate: string | null;
  companions: number;
  notes: string | null;
  validFrom: string;
  validUntil: string | null;
  weekdays: number[] | null;
  timeFrom: string | null;
  timeUntil: string | null;
  maxUses: number | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: Date;
  revokedAt: Date | null;
  /** Quien la creó sigue siendo residente vigente del lote. */
  hostCurrent: boolean;
  /** Ingresos vigentes que ya permitió. Un ingreso anulado por el supervisor no cuenta. */
  uses: number;
  lastEntryAt: Date | null;
  /** Ingreso con esta autorización que todavía no tiene salida. */
  inside: { entryId: string; since: string } | null;
  credentialId: string;
}

/**
 * Una autorización vale mientras quien la creó siga siendo residente vigente del lote. Si lo
 * quitan del padrón o se le vence el alquiler, sus invitaciones dejan de servir sin que nadie
 * tenga que anularlas una por una.
 */
export const hostIsCurrent = (a: string) => `(
  ${a}.created_by_person_id is null or exists (
    select 1 from lot_links k
     where k.person_id = ${a}.created_by_person_id and k.lot_id = ${a}.lot_id
       and k.kind in (${RESIDENT_KINDS.map((kind) => `'${kind}'`).join(', ')}) and ${linkIsCurrent('k')}))`;

export const AUTHORIZATION_SELECT = `
  select a.id, a.lot_id as "lotId", l.code as "lotCode", a.kind, a.category,
         a.guest_name as "guestName", a.guest_document as "guestDocument", a.plate, a.companions, a.notes,
         to_char(a.valid_from, 'YYYY-MM-DD') as "validFrom", to_char(a.valid_until, 'YYYY-MM-DD') as "validUntil",
         a.weekdays, to_char(a.time_from, 'HH24:MI') as "timeFrom", to_char(a.time_until, 'HH24:MI') as "timeUntil",
         a.max_uses as "maxUses", a.created_by_user_id as "createdByUserId", a.created_by_name as "createdByName",
         a.created_at as "createdAt", a.revoked_at as "revokedAt", ${hostIsCurrent('a')} as "hostCurrent",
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

const settingBetween = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** Reglas de invitaciones del barrio: las de fábrica, salvo lo que el barrio haya configurado. */
export async function communityRules(tx: Tx, communityId: string): Promise<CommunityRules> {
  const { rows } = await tx.query<{ settings: Record<string, unknown> }>('select settings from communities where id = $1', [
    communityId,
  ]);
  const settings = rows[0]?.settings ?? {};
  return {
    marginHours: settingBetween(settings.invitationMarginHours, 0, 12, DEFAULT_MARGIN_HOURS),
    maxRangeDays: settingBetween(settings.maxInvitationDays, 1, 365, DEFAULT_MAX_RANGE_DAYS),
  };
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
  plate: row.plate,
  companions: row.companions,
  notes: row.notes,
  validFrom: row.validFrom,
  validUntil: row.validUntil,
  weekdays: row.weekdays,
  timeFrom: row.timeFrom,
  timeUntil: row.timeUntil,
  invitedBy: row.createdByName,
  state,
  inside: row.inside,
});

export interface ResidentLink {
  personId: string;
  fullName: string;
  /** Vínculo vigente más fuerte con el lote: owner, cohabitant o tenant. */
  kind: string;
}

/** Vínculo de residencia vigente del usuario con el lote, o null si no es residente de ese lote. */
export async function residentLink(tx: Tx, userId: string, lotId: string): Promise<ResidentLink | null> {
  const { rows } = await tx.query<ResidentLink>(
    `select p.id as "personId", p.full_name as "fullName", k.kind
       from persons p join lot_links k on k.person_id = p.id
      where p.user_id = $1 and k.lot_id = $2 and k.kind = any($3::text[]) and ${linkIsCurrent('k')}
      order by ${orderByKind('k')} limit 1`,
    [userId, lotId, RESIDENT_KINDS],
  );
  return rows[0] ?? null;
}
