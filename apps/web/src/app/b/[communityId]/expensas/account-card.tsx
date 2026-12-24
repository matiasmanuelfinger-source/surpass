import {
  LEDGER_KIND_LABEL,
  PAYMENT_METHOD_LABEL,
  balanceText,
  formatDate,
  formatDayTime,
  formatMoney,
} from '@/lib/labels';
import type { FeeAccount, LedgerEntry } from '@/lib/types';

/** Qué dice cada movimiento debajo del concepto: vencimiento, medio de pago o motivo. */
function detailOf(e: LedgerEntry): string | null {
  if (e.kind === 'payment') {
    const how = e.method ? PAYMENT_METHOD_LABEL[e.method] : '';
    return [`${how} del ${formatDate(e.paidOn as string)}`, e.reference].filter(Boolean).join(' · ');
  }
  if (e.kind === 'reversal') return `Motivo: ${e.reason}`;
  return e.dueDate ? `Vence el ${formatDate(e.dueDate)}` : null;
}

/** La cuenta de una UF: el saldo grande arriba y los movimientos, el más nuevo primero. */
export function AccountCard({
  account,
  actions,
  children,
}: {
  account: FeeAccount;
  actions?: (e: LedgerEntry) => React.ReactNode;
  /** Lo que va debajo del saldo, como el botón para pagar. */
  children?: React.ReactNode;
}) {
  const owes = account.balance > 0.005;
  return (
    <article className="ficha cuenta-uf" aria-label={`Cuenta de la UF ${account.code}`}>
      <div className="obra-cabeza">
        <h2>UF {account.code}</h2>
        <span className={`etiqueta ${owes ? 'dorada' : 'verde'}`}>{balanceText(account.balance)}</span>
      </div>
      {children}
      {account.entries.length === 0 ? (
        <p className="apagado">Todavía no hay movimientos en esta cuenta.</p>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Concepto</th>
                <th className="numero">Debe</th>
                <th className="numero">Pagó</th>
                {actions && <th>Acciones</th>}
              </tr>
            </thead>
            <tbody>
              {account.entries.map((e) => (
                <tr key={e.id} className={e.reversedBy && !e.partlyReversed ? 'anulado' : undefined}>
                  <td>{formatDayTime(e.createdAt)}</td>
                  <td>
                    <strong>{e.concept}</strong>
                    <small className="apagado">
                      {[LEDGER_KIND_LABEL[e.kind], detailOf(e), e.reversedBy ? (e.partlyReversed ? 'Devuelto en parte' : 'Anulado') : e.refunded > 0 ? 'Devuelto en parte' : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </td>
                  <td className="numero">{e.amount > 0 ? formatMoney(e.amount) : ''}</td>
                  <td className="numero">{e.amount < 0 ? formatMoney(-e.amount) : ''}</td>
                  {actions && <td>{actions(e)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </article>
  );
}
