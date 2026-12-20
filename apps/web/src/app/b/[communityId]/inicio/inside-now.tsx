'use client';

import Link from 'next/link';
import { useState } from 'react';
import { InsideFilters } from '@/components/inside-filters';
import { filterInside, historyHref, type InsideFilter } from '@/lib/inside';
import { CATEGORY_LABEL, formatTime } from '@/lib/labels';
import type { InsideEntry } from '@/lib/types';

export function InsideNow({ communityId, inside }: { communityId: string; inside: InsideEntry[] }) {
  const [filter, setFilter] = useState<InsideFilter>({});
  const shown = filterInside(inside, filter);
  return (
    <section className="seccion" aria-labelledby="adentro-titulo" id="adentro">
      <h2 id="adentro-titulo">Adentro ahora ({inside.length})</h2>
      {inside.length === 0 ? (
        <div className="vacio">
          <strong>No hay visitas adentro</strong>
          Cuando la guardia registra un ingreso, la persona aparece acá hasta que sale.
        </div>
      ) : (
        <>
          <InsideFilters communityId={communityId} inside={inside} shown={shown.length} filter={filter} onChange={setFilter} />
          <ul className="adentro" aria-label="Quienes están adentro">
            {shown.map((entry) => {
              const href = historyHref(communityId, entry);
              return (
                <li key={entry.entryId} className={entry.overdue || entry.pastCurfew ? 'excedido' : undefined}>
                  <div>
                    {href ? (
                      <Link href={href} aria-label={`Historial de visitas de ${entry.fullName}`}>
                        <strong>{entry.fullName}</strong>
                      </Link>
                    ) : (
                      <strong>{entry.fullName}</strong>
                    )}
                    <span className="apagado">
                      {CATEGORY_LABEL[entry.category]} · UF {entry.lotCode} · desde las {formatTime(entry.since)}
                      {entry.plate && ` · ${entry.plate}`}
                    </span>
                  </div>
                  {entry.pastCurfew ? (
                    <span className="etiqueta roja">Pasó el toque de queda</span>
                  ) : entry.overdue ? (
                    <span className="etiqueta roja">Pasó su permanencia</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
