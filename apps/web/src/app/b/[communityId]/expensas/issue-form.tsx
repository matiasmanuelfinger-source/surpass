'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMoney, monthLabel, parseMoney } from '@/lib/labels';
import type { FeeBalance, FeePeriod } from '@/lib/types';

/** El mes que viene, en hora de Argentina (AAAA-MM). */
const nextMonth = () => {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
};

/** Liquidar un mes: el monto de cada UF, con un atajo para poner el mismo en todas. */
export function IssueForm({ communityId, lots }: { communityId: string; lots: FeeBalance[] }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [period, setPeriod] = useState(nextMonth);
  const [due, setDue] = useState(() => `${nextMonth()}-10`);
  const [same, setSame] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const items = lots
      .map((l) => ({ lotId: l.lotId, amount: parseMoney(amounts[l.lotId] ?? '') }))
      .filter((i): i is { lotId: string; amount: number } => i.amount !== null);
    void form.run(async () => {
      setNotice(null);
      const made = await api<FeePeriod>('POST', `/communities/${communityId}/fees/periods`, {
        period,
        dueDate: due,
        items,
      });
      setNotice(
        `Liquidaste ${monthLabel(made.period)}: ${made.units} UF por ${formatMoney(made.total)}. ` +
          'Cada vecino lo ve en su cuenta.',
      );
      setAmounts({});
      setSame('');
      router.refresh();
    });
  }

  return (
    <form className="ficha seccion liquidar" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Liquidar un mes</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <div className="ficha-campos">
        <div className="ficha-fila">
          <div className="campo angosto">
            <label htmlFor={`${id}-mes`}>Mes</label>
            <input
              id={`${id}-mes`}
              type="month"
              required
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                if (e.target.value) setDue(`${e.target.value}-10`);
              }}
            />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-vence`}>Vence</label>
            <input id={`${id}-vence`} type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-todas`}>Mismo monto para todas</label>
            <input id={`${id}-todas`} inputMode="decimal" value={same} onChange={(e) => setSame(e.target.value)} />
          </div>
          <button
            type="button"
            className="boton secundario"
            disabled={parseMoney(same) === null}
            onClick={() => setAmounts(Object.fromEntries(lots.map((l) => [l.lotId, same])))}
          >
            Poner en todas
          </button>
        </div>
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>UF</th>
                <th>Monto del mes</th>
              </tr>
            </thead>
            <tbody>
              {lots.map((l) => (
                <tr key={l.lotId}>
                  <td>
                    <label htmlFor={`${id}-uf-${l.lotId}`}>UF {l.code}</label>
                  </td>
                  <td>
                    <input
                      id={`${id}-uf-${l.lotId}`}
                      inputMode="decimal"
                      placeholder="Sin cargo"
                      value={amounts[l.lotId] ?? ''}
                      onChange={(e) => setAmounts({ ...amounts, [l.lotId]: e.target.value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorNote message={form.error} />
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending}>
            {form.pending ? 'Liquidando…' : 'Liquidar el mes'}
          </button>
          <small className="apagado">
            Un mes se liquida una sola vez. Lo cargado por error se anula desde la cuenta de la UF.
          </small>
        </div>
      </div>
    </form>
  );
}
