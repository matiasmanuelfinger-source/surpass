import { z } from 'zod';
import { Tx } from '../db/database';

/**
 * Reglas de acceso que cada barrio puede ajustar, con su valor de fábrica y entre qué valores se
 * pueden mover. Se guardan en `communities.settings`; lo que falta o está fuera de rango vale lo
 * de fábrica, así un dato mal cargado nunca deja al barrio sin regla.
 */
export const ACCESS_RULES = {
  /** Cuánto espera la guardia la respuesta de la UF por el portal antes de llamar por teléfono. */
  consultationTimeoutSeconds: { min: 15, max: 600, factory: 60 },
  /** Horas de margen antes y después de una invitación con fecha. */
  invitationMarginHours: { min: 0, max: 12, factory: 3 },
  /** Días que puede abarcar, como mucho, una invitación por varios días. */
  maxInvitationDays: { min: 1, max: 365, factory: 30 },
  /** Permanencia máxima de un delivery, fijada al entrar. */
  deliveryStayMinutes: { min: 5, max: 1440, factory: 60 },
  /** Permanencia máxima de un servicio, fijada al entrar. */
  serviceStayMinutes: { min: 15, max: 1440, factory: 240 },
  /** Cuánto tiene la UF para responder la consulta por el portal; después hay que consultar de nuevo. */
  consultationAnswerMinutes: { min: 2, max: 60, factory: 10 },
  /** Durante cuánto sirve una aprobación de la UF para registrar el ingreso. */
  approvalValidMinutes: { min: 5, max: 240, factory: 30 },
  /** Cuánto antes del comienzo de un evento el puesto deja entrar a sus invitados. */
  eventEarlyEntryMinutes: { min: 0, max: 240, factory: 60 },
  /** Cuántas horas frena un rechazo de la UF a la misma visita. */
  rejectionHours: { min: 1, max: 72, factory: 12 },
  /** Cuántos días ve el vecino en el portal los paquetes que ya salieron de la guardia. */
  parcelHistoryDays: { min: 7, max: 365, factory: 30 },
  /** Con cuántos días de anticipación avisa un seguro o ART por vencer. */
  insuranceNoticeDays: { min: 1, max: 90, factory: 15 },
  /** Cuántos días se guardan las fotos que saca el puesto al registrar un ingreso; después se borran. */
  movementPhotoDays: { min: 30, max: 3650, factory: 3650 },
} as const;

export type AccessRuleKey = keyof typeof ACCESS_RULES;
export type AccessRules = Record<AccessRuleKey, number>;
export const ACCESS_RULE_KEYS = Object.keys(ACCESS_RULES) as AccessRuleKey[];

type Settings = Record<string, unknown>;
const asObject = (value: unknown): Settings => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Settings) : {});

/** Dónde vive cada regla dentro de los ajustes del barrio. */
function storedValue(settings: Settings, key: AccessRuleKey): unknown {
  if (key === 'deliveryStayMinutes') return asObject(settings.stayLimits).delivery;
  if (key === 'serviceStayMinutes') return asObject(settings.stayLimits).service;
  return settings[key];
}

export function accessRulesOf(settings: unknown): AccessRules {
  const stored = asObject(settings);
  return Object.fromEntries(
    ACCESS_RULE_KEYS.map((key) => {
      const { min, max, factory } = ACCESS_RULES[key];
      const value = storedValue(stored, key);
      return [key, typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : factory];
    }),
  ) as AccessRules;
}

/** Los ajustes del barrio con las reglas nuevas puestas en su lugar; lo demás queda como estaba. */
export function withAccessRules(settings: unknown, rules: AccessRules): Settings {
  const stored = asObject(settings);
  return {
    ...stored,
    consultationTimeoutSeconds: rules.consultationTimeoutSeconds,
    invitationMarginHours: rules.invitationMarginHours,
    maxInvitationDays: rules.maxInvitationDays,
    consultationAnswerMinutes: rules.consultationAnswerMinutes,
    approvalValidMinutes: rules.approvalValidMinutes,
    eventEarlyEntryMinutes: rules.eventEarlyEntryMinutes,
    rejectionHours: rules.rejectionHours,
    parcelHistoryDays: rules.parcelHistoryDays,
    insuranceNoticeDays: rules.insuranceNoticeDays,
    movementPhotoDays: rules.movementPhotoDays,
    stayLimits: { ...asObject(stored.stayLimits), delivery: rules.deliveryStayMinutes, service: rules.serviceStayMinutes },
  };
}

/** ¿El barrio pide seguro o ART al día para que entren empleados y proveedores del padrón? De fábrica, no. */
export const requireInsuranceOf = (settings: unknown): boolean => asObject(settings).requireInsurance === true;

export const withRequireInsurance = (settings: unknown, value: boolean): Settings => ({
  ...asObject(settings),
  requireInsurance: value,
});

/** Reglas que la base lee sola, dentro de una consulta: viven en el primer nivel de los ajustes. */
type SqlRule =
  | 'consultationAnswerMinutes'
  | 'approvalValidMinutes'
  | 'eventEarlyEntryMinutes'
  | 'rejectionHours'
  | 'parcelHistoryDays'
  | 'insuranceNoticeDays'
  | 'movementPhotoDays';

/**
 * La regla `key` del barrio `community` (una expresión SQL que da su id), leída en la misma
 * consulta. Igual que `accessRulesOf`: lo que falta, no es un entero o está fuera de rango vale lo
 * de fábrica.
 */
export function ruleSql(key: SqlRule, community: string): string {
  const { min, max, factory } = ACCESS_RULES[key];
  const raw = `(c.settings->>'${key}')`;
  return `coalesce((select case when jsonb_typeof(c.settings->'${key}') = 'number' and ${raw} ~ '^[0-9]{1,6}$'
                                 and ${raw}::int between ${min} and ${max} then ${raw}::int end
                      from communities c where c.id = ${community}), ${factory})`;
}

export async function readAccessRules(tx: Tx, communityId: string): Promise<AccessRules> {
  const { rows } = await tx.query<{ settings: unknown }>('select settings from communities where id = $1', [communityId]);
  return accessRulesOf(rows[0]?.settings);
}

/** Permanencia máxima, en minutos, de quien entra como delivery o servicio. Los demás no tienen. */
export async function stayLimit(tx: Tx, communityId: string, category: string): Promise<number | null> {
  if (category !== 'delivery' && category !== 'service') return null;
  const rules = await readAccessRules(tx, communityId);
  return category === 'delivery' ? rules.deliveryStayMinutes : rules.serviceStayMinutes;
}

/**
 * Toque de queda: desde qué hora no puede seguir adentro cada tipo de visita. Sin hora, ese tipo
 * no tiene. De fábrica ninguno tiene. Vive en `communities.settings.curfew`.
 */
export const CURFEW_CATEGORIES = ['visit', 'delivery', 'service', 'provider', 'employee'] as const;
export type CurfewCategory = (typeof CURFEW_CATEGORIES)[number];
export type CurfewRules = Record<CurfewCategory, string | null>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** El toque de queda empieza entre las 12:00 y las 05:00: corre hasta las 6 de la mañana. */
export const isCurfewStart = (value: string): boolean => TIME.test(value) && (value >= '12:00' || value <= '05:00');
export const CURFEW_TIME_MESSAGE = 'Escribí la hora como 20:00';
export const CURFEW_WINDOW_MESSAGE = 'El toque de queda empieza entre las 12:00 y las 05:00';

/** Una hora de toque de queda, o nada (vacía o nula) para no tener. */
export const curfewTime = z.preprocess(
  (value) => (value === '' ? null : value),
  z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: CURFEW_TIME_MESSAGE, abort: true })
    .refine(isCurfewStart, CURFEW_WINDOW_MESSAGE)
    .nullable(),
);

/** Lo que falta o está mal cargado vale "sin toque de queda". */
export function curfewRulesOf(settings: unknown): CurfewRules {
  const stored = asObject(asObject(settings).curfew);
  return Object.fromEntries(
    CURFEW_CATEGORIES.map((category) => {
      const value = stored[category];
      return [category, typeof value === 'string' && isCurfewStart(value) ? value : null];
    }),
  ) as CurfewRules;
}

export function withCurfewRules(settings: unknown, curfew: CurfewRules): Settings {
  return { ...asObject(settings), curfew };
}

/**
 * Cuándo empieza el toque de queda de quien entra: la hora propia de su invitación, que fija la
 * administración; si no tiene, la hora propia de la persona del padrón; si no
 * tiene, la de la UF a la que va; si tampoco, la de su tipo de visita. Un residente no tiene.
 * `enteredAt` nulo es "ahora". Un invitado a un evento no la tiene antes de que el evento termine.
 */
export async function curfewAt(
  tx: Tx,
  communityId: string,
  category: string,
  personId: string | null,
  lotId: string | null,
  visit: { enteredAt?: string | null; eventGuestId?: string | null; authorizationId?: string | null } = {},
): Promise<Date | null> {
  if (category === 'resident') return null;
  const { enteredAt = null, eventGuestId = null, authorizationId = null } = visit;
  const { rows } = await tx.query<{ settings: unknown; invitation: string | null; own: string | null; unit: string | null }>(
    `select settings, (select to_char(curfew_time, 'HH24:MI') from authorizations where id = $4) as invitation,
            (select to_char(curfew_time, 'HH24:MI') from persons where id = $2) as own,
            (select to_char(curfew_time, 'HH24:MI') from lots where id = $3) as unit
       from communities where id = $1`,
    [communityId, personId, lotId, authorizationId],
  );
  const start =
    rows[0]?.invitation ??
    rows[0]?.own ??
    rows[0]?.unit ??
    curfewRulesOf(rows[0]?.settings)[category as CurfewCategory] ??
    null;
  if (!start) return null;
  // Un invitado a un evento puede quedarse hasta que el evento termina, aunque sea más tarde.
  const at = await tx.query<{ at: Date }>(
    `select greatest(curfew_start(coalesce($1::timestamptz, now()), $2::time),
                     (select e.ends_at from event_guests g join events e on e.id = g.event_id where g.id = $3)) as at`,
    [enteredAt, start, eventGuestId],
  );
  return at.rows[0].at;
}
