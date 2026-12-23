'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMoney, formatWeight, parseMoney } from '@/lib/labels';

type Outcome = 'fined' | 'warning' | 'dismissed';
const OUTCOMES: [Outcome, string][] = [
  ['fined', 'Multa'],
  ['warning', 'Apercibimiento'],
  ['dismissed', 'Anular el acta'],
];

/** La resolución del acta: se hace una sola vez y no se cambia. */
export function DecisionForm({
  communityId,
  infractionId,
  priorCount,
  suggestedFine,
}: {
  communityId: string;
  infractionId: string;
  priorCount: number;
  suggestedFine: number | null;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [outcome, setOutcome] = useState<Outcome>('warning');

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const amount = parseMoney(String(data.get('fineAmount') ?? '').trim());
    void form.run(async () => {
      await api('POST', `/communities/${communityId}/infractions/${infractionId}/decision`, {
        outcome,
        fineAmount: outcome === 'fined' ? amount || 0 : null,
        reason: String(data.get('reason') ?? '').trim(),
      });
      router.refresh();
    });
  }

  return (
    <form className="acta-parte" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h3 id={`${id}-titulo`}>Resolver el acta</h3>
      <p className="aviso nota" role="note">
        {priorCount === 0
          ? 'Es la primera sanción de esta UF por este tipo de infracción en el último año.'
          : `Reincidencia: la UF ya tuvo ${priorCount === 1 ? 'una sanción' : `${priorCount} sanciones`} por este tipo de infracción en el último año.`}
        {suggestedFine !== null && ` El reglamento sugiere una multa de ${formatMoney(suggestedFine)}.`}
      </p>
      <fieldset className="opciones">
        <legend>Resolución</legend>
        {OUTCOMES.map(([value, label]) => (
          <label key={value}>
            <input type="radio" name="outcome" checked={outcome === value} onChange={() => setOutcome(value)} />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="ficha-campos">
        {outcome === 'fined' && (
          <div className="campo angosto">
            <label htmlFor={`${id}-monto`}>Monto en pesos</label>
            <input
              id={`${id}-monto`}
              name="fineAmount"
              inputMode="decimal"
              required
              placeholder="50.000"
              defaultValue={suggestedFine === null ? '' : formatWeight(suggestedFine)}
            />
          </div>
        )}
        <div className="campo">
          <label htmlFor={`${id}-motivo`}>Motivo</label>
          <textarea id={`${id}-motivo`} name="reason" required maxLength={1000} rows={3} />
        </div>
        <ErrorNote message={form.error} />
        <p className="apagado">La resolución se guarda una sola vez y la UF la ve en su portal.</p>
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending}>
            Guardar la resolución
          </button>
        </div>
      </div>
    </form>
  );
}
