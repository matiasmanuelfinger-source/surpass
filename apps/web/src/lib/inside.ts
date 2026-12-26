import { CATEGORY_LABEL } from './labels';
import type { InsideEntry, MovementCategory } from './types';

/** Lo que se elige arriba de «Adentro ahora»: solo cambia qué se muestra, no lo que dice la API. */
export interface InsideFilter {
  /** Nombre, documento, patente o UF. */
  text?: string;
  category?: MovementCategory | '';
  /** Solo quienes pasaron su permanencia o el toque de queda. */
  late?: boolean;
}

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
const compact = (value: string) => value.replace(/[\s.\-]/g, '').toUpperCase();

export function filterInside(inside: InsideEntry[], filter: InsideFilter): InsideEntry[] {
  const text = filter.text?.trim() ?? '';
  return inside.filter((entry) => {
    if (filter.category && entry.category !== filter.category) return false;
    if (filter.late && !(entry.overdue || entry.pastCurfew)) return false;
    if (text === '') return true;
    const typed = compact(text);
    return (
      fold(entry.fullName).includes(fold(text)) ||
      (entry.documentNumber !== null && typed.length >= 3 && entry.documentNumber.includes(typed)) ||
      (entry.plate !== null && typed.length >= 3 && entry.plate.includes(typed)) ||
      (!!entry.ridesWithPlate && typed.length >= 3 && entry.ridesWithPlate.includes(typed)) ||
      compact(entry.lotCode) === typed
    );
  });
}

/**
 * Los vehículos con más de uno adentro: el que maneja (su patente) y los que llegaron con él. Así el
 * puesto los hace salir juntos de una vez. Uno solo en un vehículo no forma grupo.
 */
export function vehicleGroups<E extends { entryId: string; plate: string | null; ridesWithPlate: string | null }>(
  entries: E[],
): { plate: string; entries: E[] }[] {
  const groups = new Map<string, E[]>();
  for (const entry of entries) {
    const plate = entry.plate ?? entry.ridesWithPlate;
    if (!plate) continue;
    groups.set(plate, [...(groups.get(plate) ?? []), entry]);
  }
  return [...groups]
    .filter(([, list]) => list.length > 1)
    .map(([plate, list]) => ({ plate, entries: list }));
}

/** Los tipos de ingreso que hay adentro, en el orden de la lista de tipos. */
export function insideCategories(inside: InsideEntry[]): MovementCategory[] {
  const present = new Set(inside.map((entry) => entry.category));
  return (Object.keys(CATEGORY_LABEL) as MovementCategory[]).filter((category) => present.has(category));
}

/** Dónde ver todas las veces que vino: por documento y, si no lo dio, por la patente. */
export function historyHref(communityId: string, who: { documentNumber: string | null; plate: string | null }) {
  const base = `/b/${communityId}/movimientos/historial`;
  if (who.documentNumber) return `${base}?documento=${encodeURIComponent(who.documentNumber)}`;
  if (who.plate) return `${base}?patente=${encodeURIComponent(who.plate)}`;
  return null;
}
