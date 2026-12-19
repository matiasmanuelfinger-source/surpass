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
    stayLimits: { ...asObject(stored.stayLimits), delivery: rules.deliveryStayMinutes, service: rules.serviceStayMinutes },
  };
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
