'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { INFRACTION_CATEGORY_LABEL, formatMoney, formatWeight, parseMoney } from '@/lib/labels';
import type { InfractionCategory } from '@/lib/types';

export type FineSchedule = Record<InfractionCategory, number | null>;

/**
 * El reglamento de multas: cuánto es la de cada tipo. Al resolver un acta, la multa sugerida es
 * ese monto por la vez que es (la segunda, el doble). Quien no resuelve actas solo lo lee.
 */
export function FineScheduleForm({
  communityId,
  amounts,
  editable,
}: {
  communityId: string;
  amounts: FineSchedule;
  editable: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const categories = Object.keys(INFRACTION_CATEGORY_LABEL) as InfractionCategory[];

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const sent: Record<string, number | null> = {};
    for (const c of categories) {
      const text = String(data.get(c) ?? '').trim();
      const amount = parseMoney(text);
      if (amount !== null && Number.isNaN(amount)) {
        form.setError(`Escribí la multa de «${INFRACTION_CATEGORY_LABEL[c]}» como un monto, por ejemplo 50.000.`);
        return;
      }
      sent[c] = amount;
    }
    void form.run(async () => {
      setNotice(null);
      await api('PUT', `/communities/${communityId}/infractions/fine-schedule`, { amounts: sent });
      setNotice('Guardaste las multas del reglamento.');
      router.refresh();
    });
  }

  if (!editable) {
    return (
      <section className="seccion" aria-labelledby={`${id}-titulo`}>
        <h2 id={`${id}-titulo`}>Multas del reglamento</h2>
        <ul className="lista-simple">
          {categories.map((c) => (
            <li key={c}>
              {INFRACTION_CATEGORY_LABEL[c]}: {amounts[c] === null ? 'sin monto' : formatMoney(amounts[c])}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <form className="ficha" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Multas del reglamento</h2>
      <p className="ayuda">
        Cuánto es la multa de cada tipo de infracción. Al resolver un acta se sugiere ese monto por la vez que es en el
        año (la segunda, el doble; la tercera, el triple). Vacío, ese tipo no tiene monto fijo.
      </p>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <div className="ficha-campos">
        <div className="ficha-fila">
          {categories.map((c) => (
            <div className="campo mediano" key={c}>
              <label htmlFor={`${id}-${c}`}>{INFRACTION_CATEGORY_LABEL[c]} ($)</label>
              <input
                id={`${id}-${c}`}
                name={c}
                inputMode="decimal"
                placeholder="Sin monto"
                defaultValue={amounts[c] === null ? '' : formatWeight(amounts[c])}
              />
            </div>
          ))}
        </div>
        <ErrorNote message={form.error} />
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending}>
            {form.pending ? 'Guardando…' : 'Guardar las multas'}
          </button>
        </div>
      </div>
    </form>
  );
}
