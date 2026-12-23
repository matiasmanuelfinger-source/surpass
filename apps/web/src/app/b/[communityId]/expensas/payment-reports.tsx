'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { MAX_BYTES, dataUrlBytes, photoToJpeg, readAsDataUrl } from '@/components/insurance-documents';
import { ErrorNote, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { MANUAL_PAYMENT_METHODS, PAYMENT_METHOD_LABEL, dayOf, formatDate, formatDayTime, formatMoney, parseMoney } from '@/lib/labels';
import type { FeeAccount, PaymentMethod, PaymentReport } from '@/lib/types';

const STATE_LABEL: Record<PaymentReport['state'], string> = {
  pending: 'Para revisar',
  accepted: 'Aceptado',
  rejected: 'Rechazado',
};
const STATE_TAG: Record<PaymentReport['state'], string> = { pending: 'dorada', accepted: 'verde', rejected: 'roja' };

const fileLink = (communityId: string, report: PaymentReport) =>
  `/api/backend/communities/${communityId}/fees/payment-reports/${report.id}/file`;

function ReportSummary({ communityId, report }: { communityId: string; report: PaymentReport }) {
  return (
    <div>
      <strong>
        UF {report.lotCode}: {formatMoney(report.amount)}
      </strong>{' '}
      <span className={`etiqueta ${STATE_TAG[report.state]}`}>{STATE_LABEL[report.state]}</span>
      <span className="apagado bloque">
        {PAYMENT_METHOD_LABEL[report.method]} del {formatDate(report.paidOn)}
        {report.reference && ` · ${report.reference}`} · lo informó {report.reportedByName} el{' '}
        {formatDayTime(report.createdAt)}
      </span>
      {report.note && <span className="bloque">«{report.note}»</span>}
      {report.state === 'rejected' && report.reason && (
        <span className="bloque">
          Motivo del rechazo: <strong>{report.reason}</strong>
        </span>
      )}
      {report.state === 'accepted' && report.reviewedByName && (
        <span className="apagado bloque">Lo anotó en la cuenta {report.reviewedByName}.</span>
      )}
      <a className="enlace" href={fileLink(communityId, report)} target="_blank" rel="noopener">
        Ver el comprobante
      </a>
    </div>
  );
}

/** El vecino informa una transferencia o un depósito con el comprobante, y ve en qué quedó. */
export function ReportPayment({
  communityId,
  accounts,
  reports,
}: {
  communityId: string;
  accounts: FeeAccount[];
  reports: PaymentReport[];
}) {
  const id = useId();
  const router = useRouter();
  const save = useSubmit();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ dataUrl: string; name: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function pick(picked: File | undefined) {
    setFileError(null);
    setFile(null);
    if (!picked) return;
    try {
      const dataUrl = picked.type === 'application/pdf' ? await readAsDataUrl(picked) : await photoToJpeg(picked);
      if (dataUrlBytes(dataUrl) > MAX_BYTES) {
        setFileError('El archivo pesa más de 2 MB. Sacale una foto o guardalo con menos calidad.');
      } else {
        setFile({
          dataUrl,
          name: picked.type === 'application/pdf' ? picked.name : picked.name.replace(/\.[^.]+$/, '') + '.jpg',
        });
      }
    } catch {
      setFileError('Ese archivo no se puede usar. Subí un PDF o una foto.');
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    const form = event.currentTarget;
    const data = new FormData(form);
    const amount = parseMoney(String(data.get('amount') ?? ''));
    if (amount === null || Number.isNaN(amount) || amount <= 0) {
      setFileError(null);
      save.setError('Escribí el monto que pagaste, por ejemplo 85.000 o 1.234,50.');
      return;
    }
    if (!file) {
      setFileError('Adjuntá el comprobante: el PDF del banco o una foto.');
      return;
    }
    void save.run(async () => {
      const saved = await api<PaymentReport>('POST', `/communities/${communityId}/fees/payment-reports`, {
        lotId: String(data.get('lotId')),
        amount,
        paidOn: String(data.get('paidOn')),
        method: String(data.get('method')) as PaymentMethod,
        reference: String(data.get('reference') ?? ''),
        note: String(data.get('note') ?? ''),
        file: file.dataUrl,
        fileName: file.name,
      });
      form.reset();
      setFile(null);
      if (input.current) input.current.value = '';
      setNotice(
        `Informaste un pago de ${formatMoney(saved.amount)} para la UF ${saved.lotCode}. La administración lo revisa y, cuando lo acepta, entra a tu cuenta.`,
      );
      router.refresh();
    });
  }

  return (
    <section className="seccion" aria-labelledby={`${id}-titulo`}>
      <h2 id={`${id}-titulo`}>Pagos que informaste</h2>
      <p className="apagado">Si pagaste por transferencia o depósito, informalo con el comprobante.</p>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <NewItem label="Informar un pago" open={false}>
        <form className="formulario" onSubmit={submit} aria-label="Informar un pago">
          {accounts.length > 1 ? (
            <label className="campo">
              <span>UF</span>
              <select name="lotId">
                {accounts.map((a) => (
                  <option key={a.lotId} value={a.lotId}>
                    UF {a.code}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <input type="hidden" name="lotId" value={accounts[0]?.lotId} />
          )}
          <div className="ficha-campos">
            <label className="campo">
              <span>Monto</span>
              <input name="amount" inputMode="decimal" placeholder="85.000" required />
            </label>
            <label className="campo">
              <span>Fecha del pago</span>
              <input name="paidOn" type="date" max={dayOf(new Date())} defaultValue={dayOf(new Date())} required />
            </label>
            <label className="campo">
              <span>Cómo pagaste</span>
              <select name="method" defaultValue="transfer">
                {MANUAL_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="campo">
              <span>Número de operación (opcional)</span>
              <input name="reference" maxLength={120} />
            </label>
          </div>
          <label className="campo">
            <span>Nota para la administración (opcional)</span>
            <input name="note" maxLength={500} placeholder="Por ejemplo: expensas de enero" />
          </label>
          <label className="campo">
            <span>Comprobante (PDF o foto)</span>
            <input
              ref={input}
              type="file"
              accept="application/pdf,image/*"
              onChange={(e) => void pick(e.target.files?.[0])}
            />
          </label>
          <ErrorNote message={fileError ?? save.error} />
          <button type="submit" className="boton" disabled={save.pending}>
            Informar el pago
          </button>
        </form>
      </NewItem>
      {reports.length > 0 && (
        <ul className="lista-seguros" aria-label="Pagos informados">
          {reports.map((report) => (
            <li key={report.id}>
              <ReportSummary communityId={communityId} report={report} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** La administración revisa los pagos informados: los acepta (entran a la cuenta) o los rechaza con motivo. */
export function ReviewPaymentReports({ communityId, reports }: { communityId: string; reports: PaymentReport[] }) {
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const pending = reports.filter((r) => r.state === 'pending');
  const reviewed = reports.filter((r) => r.state !== 'pending');
  return (
    <section className="seccion" aria-labelledby="informados">
      <h2 id="informados">Pagos informados por los vecinos</h2>
      <p className="apagado">
        Mirá el comprobante y, si el dinero entró, aceptalo: el pago se anota solo en la cuenta de la UF.
      </p>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      {pending.length === 0 ? (
        <div className="vacio">
          <strong>No hay pagos para revisar</strong>
          Cuando un vecino informe un pago desde el portal, aparece acá.
        </div>
      ) : (
        <ul className="lista-seguros" aria-label="Pagos para revisar">
          {pending.map((report) => (
            <li key={report.id}>
              <ReportSummary communityId={communityId} report={report} />
              <ReviewActions
                communityId={communityId}
                report={report}
                onDone={(text) => {
                  setNotice(text);
                  router.refresh();
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {reviewed.length > 0 && (
        <>
          <h3>Ya revisados</h3>
          <ul className="lista-seguros" aria-label="Pagos revisados">
            {reviewed.map((report) => (
              <li key={report.id}>
                <ReportSummary communityId={communityId} report={report} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ReviewActions({
  communityId,
  report,
  onDone,
}: {
  communityId: string;
  report: PaymentReport;
  onDone: (text: string) => void;
}) {
  const action = useSubmit();
  const [rejecting, setRejecting] = useState(false);
  const path = `/communities/${communityId}/fees/payment-reports/${report.id}`;
  const what = `${formatMoney(report.amount)} de la UF ${report.lotCode}`;
  return (
    <div className="acciones">
      <ErrorNote message={action.error} />
      {rejecting ? (
        <form
          className="formulario"
          aria-label={`Rechazar el pago de ${what}`}
          onSubmit={(event) => {
            event.preventDefault();
            const reason = String(new FormData(event.currentTarget).get('reason') ?? '');
            void action.run(async () => {
              await api('POST', `${path}/reject`, { reason });
              onDone(`Rechazaste el pago de ${what}. El vecino ve el motivo en el portal.`);
            });
          }}
        >
          <label className="campo">
            <span>Por qué lo rechazás</span>
            <input name="reason" maxLength={500} required placeholder="Por ejemplo: no llegó la transferencia" />
          </label>
          <button type="submit" className="boton" disabled={action.pending}>
            Rechazar el pago
          </button>
          <button type="button" className="boton secundario" onClick={() => setRejecting(false)}>
            Volver
          </button>
        </form>
      ) : (
        <>
          <button
            type="button"
            className="boton chico"
            disabled={action.pending}
            aria-label={`Aceptar el pago de ${what}`}
            onClick={() =>
              void action.run(async () => {
                await api('POST', `${path}/accept`, {});
                onDone(`Aceptaste el pago de ${what}: ya figura en la cuenta de la UF.`);
              })
            }
          >
            Aceptar y anotar el pago
          </button>
          <button
            type="button"
            className="boton chico secundario"
            aria-label={`Rechazar el pago de ${what}`}
            onClick={() => setRejecting(true)}
          >
            Rechazar
          </button>
        </>
      )}
    </div>
  );
}
