'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMoney, formatShare, monthLabel, parseDecimal, parseMoney } from '@/lib/labels';
import type { FeeBalance, FeePeriod } from '@/lib/types';

type Mode = 'byUnit' | 'byShare';

/** El mes que viene, en hora de Argentina (AAAA-MM). */
const nextMonth = () => {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * Liquidar un mes: el monto de cada UF (con un atajo para poner el mismo en todas) o un total que
 * la API reparte según el coeficiente de cada UF. Opcional: interés por mora sobre lo vencido.
 */
export function IssueForm({ communityId, lots }: { communityId: string; lots: FeeBalance[] }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [period, setPeriod] = useState(nextMonth);
  const [due, setDue] = useState(() => `${nextMonth()}-10`);
  const [same, setSame] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(() => (lots.some((l) => l.share !== null) ? 'byShare' : 'byUnit'));
  const [total, setTotal] = useState('');
  const [interest, setInterest] = useState('');
  const [interestMode, setInterestMode] = useState<'monthly' | 'daily'>('monthly');
  const [shares, setShares] = useState<Record<string, string>>(() =>
    Object.fromEntries(lots.map((l) => [l.lotId, l.share === null ? '' : String(l.share).replace('.', ',')])),
  );
  const [sharesNotice, setSharesNotice] = useState<string | null>(null);
  const saving = useSubmit();
  const shareSum = lots.reduce((sum, l) => sum + (parseDecimal(shares[l.lotId] ?? '') || 0), 0);

  function saveShares() {
    void saving.run(async () => {
      setSharesNotice(null);
      await api('POST', `/communities/${communityId}/fees/shares`, {
        shares: lots.map((l) => ({ lotId: l.lotId, share: parseDecimal(shares[l.lotId] ?? '') })),
      });
      setSharesNotice('Guardaste los coeficientes.');
      router.refresh();
    });
  }

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const items = lots
      .map((l) => ({ lotId: l.lotId, amount: parseMoney(amounts[l.lotId] ?? '') }))
      .filter((i): i is { lotId: string; amount: number } => i.amount !== null);
    const percent = parseDecimal(interest);
    void form.run(async () => {
      setNotice(null);
      const made = await api<FeePeriod & { interest: number }>('POST', `/communities/${communityId}/fees/periods`, {
        period,
        dueDate: due,
        ...(mode === 'byShare' ? { total: parseMoney(total) } : { items }),
        ...(percent ? { lateInterestPercent: percent, lateInterestMode: interestMode } : {}),
      });
      setNotice(
        `Liquidaste ${monthLabel(made.period)}: ${made.units} UF por ${formatMoney(made.total)}. ` +
          (made.interest > 0 ? `Interés por mora: ${formatMoney(made.interest)}. ` : '') +
          'Cada vecino lo ve en su cuenta.',
      );
      setAmounts({});
      setSame('');
      setTotal('');
      setInterest('');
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
          <div className="campo">
            <label htmlFor={`${id}-mora`}>Interés por mora (%)</label>
            <input
              id={`${id}-mora`}
              inputMode="decimal"
              placeholder="Sin interés"
              aria-describedby={`${id}-mora-ayuda`}
              value={interest}
              onChange={(e) => setInterest(e.target.value)}
            />
            <small id={`${id}-mora-ayuda`} className="apagado">
              {interestMode === 'daily'
                ? 'Por cada día de atraso de lo vencido, hasta 1 % por día.'
                : 'Sobre lo vencido de cada UF, hasta 20 %.'}
            </small>
          </div>
          <div className="campo">
            <label htmlFor={`${id}-mora-como`}>Cómo se cuenta el interés</label>
            <select
              id={`${id}-mora-como`}
              value={interestMode}
              onChange={(e) => setInterestMode(e.target.value as 'monthly' | 'daily')}
            >
              <option value="monthly">De una vez sobre lo vencido</option>
              <option value="daily">Por día de atraso</option>
            </select>
          </div>
        </div>
        <fieldset className="opciones fichas">
          <legend>Cómo se liquida</legend>
          <label>
            <input type="radio" name={`${id}-modo`} checked={mode === 'byShare'} onChange={() => setMode('byShare')} />
            Un total repartido por coeficiente
          </label>
          <label>
            <input type="radio" name={`${id}-modo`} checked={mode === 'byUnit'} onChange={() => setMode('byUnit')} />
            Un monto por UF
          </label>
        </fieldset>
        {mode === 'byShare' ? (
          <div className="ficha-fila">
            <div className="campo angosto">
              <label htmlFor={`${id}-total`}>Total del mes</label>
              <input
                id={`${id}-total`}
                inputMode="decimal"
                required
                value={total}
                onChange={(e) => setTotal(e.target.value)}
              />
            </div>
            <p className="apagado">
              Se reparte entre las UF con coeficiente, en proporción a cada uno. Los centavos que sobran del redondeo
              van a la UF de mayor coeficiente.
            </p>
          </div>
        ) : (
          <div className="ficha-fila">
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
        )}
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>UF</th>
                {mode === 'byShare' ? <th>Coeficiente (%)</th> : <th>Monto del mes</th>}
              </tr>
            </thead>
            <tbody>
              {lots.map((l) => (
                <tr key={l.lotId}>
                  <td>
                    <label htmlFor={`${id}-uf-${l.lotId}`}>UF {l.code}</label>
                  </td>
                  <td>
                    {mode === 'byShare' ? (
                      <input
                        id={`${id}-uf-${l.lotId}`}
                        inputMode="decimal"
                        placeholder="Sin coeficiente"
                        title={formatShare(l.share)}
                        value={shares[l.lotId] ?? ''}
                        onChange={(e) => setShares({ ...shares, [l.lotId]: e.target.value })}
                      />
                    ) : (
                      <input
                        id={`${id}-uf-${l.lotId}`}
                        inputMode="decimal"
                        placeholder="Sin cargo"
                        value={amounts[l.lotId] ?? ''}
                        onChange={(e) => setAmounts({ ...amounts, [l.lotId]: e.target.value })}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {mode === 'byShare' && (
          <div className="acciones">
            <button type="button" className="boton secundario" disabled={saving.pending} onClick={saveShares}>
              {saving.pending ? 'Guardando…' : 'Guardar coeficientes'}
            </button>
            <small className="apagado">
              Suman {shareSum.toLocaleString('es-AR', { maximumFractionDigits: 6 })} %. No hace falta que den 100: el
              reparto es proporcional.
            </small>
            {sharesNotice && (
              <span className="aviso exito" role="status">
                {sharesNotice}
              </span>
            )}
          </div>
        )}
        <ErrorNote message={saving.error} />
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
