'use client';

import { CATEGORY_LABEL } from '@/lib/labels';
import { insideCategories, type InsideFilter } from '@/lib/inside';
import type { InsideEntry, MovementCategory } from '@/lib/types';

/**
 * Arriba de «Adentro ahora»: buscar por nombre, documento, patente o UF, elegir un tipo, ver solo a
 * quienes se pasaron y bajar la planilla (por ejemplo, para una evacuación).
 */
export function InsideFilters({
  communityId,
  inside,
  shown,
  filter,
  onChange,
}: {
  communityId: string;
  inside: InsideEntry[];
  shown: number;
  filter: InsideFilter;
  onChange: (filter: InsideFilter) => void;
}) {
  const late = inside.filter((entry) => entry.overdue || entry.pastCurfew).length;
  const categories = insideCategories(inside);
  const filtered = shown !== inside.length;
  return (
    <div className="filtros-adentro" role="search" aria-label="Filtrar adentro ahora">
      <input
        type="search"
        aria-label="Buscar adentro"
        placeholder="Nombre, DNI, patente o UF"
        value={filter.text ?? ''}
        onChange={(e) => onChange({ ...filter, text: e.target.value })}
      />
      {categories.length > 1 && (
        <select
          aria-label="Tipo de ingreso"
          value={filter.category ?? ''}
          onChange={(e) => onChange({ ...filter, category: e.target.value as MovementCategory | '' })}
        >
          <option value="">Todos los tipos</option>
          {categories.map((category) => (
            <option key={category} value={category}>
              {CATEGORY_LABEL[category]}
            </option>
          ))}
        </select>
      )}
      {late > 0 && (
        <label className="elegir">
          <input
            type="checkbox"
            checked={filter.late ?? false}
            onChange={(e) => onChange({ ...filter, late: e.target.checked })}
          />
          Solo excedidos ({late})
        </label>
      )}
      <a
        className="boton chico secundario"
        href={`/api/backend/communities/${communityId}/movements/inside/export`}
        download
      >
        Descargar planilla
      </a>
      {filtered && (
        <p className="apagado" role="status">
          Se {shown === 1 ? 've 1' : `ven ${shown}`} de {inside.length}.{' '}
          <button type="button" className="enlace" onClick={() => onChange({})}>
            Ver todos
          </button>
        </p>
      )}
    </div>
  );
}
