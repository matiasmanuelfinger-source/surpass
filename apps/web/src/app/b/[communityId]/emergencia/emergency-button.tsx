'use client';

import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { EMERGENCY_KIND_LABEL, EMERGENCY_OUTCOME_LABEL, formatDayTime, formatTime } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Emergency, EmergencyKind, PortalLot } from '@/lib/types';

/** Mientras hay una emergencia abierta, el portal pregunta cada 3 segundos si alguien ya va. */
const POLL_MS = 3000;
const KINDS: EmergencyKind[] = ['medical', 'security', 'fire', 'other'];

function statusText(emergency: Emergency): string {
  if (emergency.state === 'attending') {
    return `${emergency.attendedByName}, de la guardia, va en camino desde las ${formatTime(emergency.attendedAt!)}.`;
  }
  return `La guardia ya ve tu aviso de las ${formatTime(emergency.createdAt)}. En cuanto alguien la tome, lo vas a ver acá.`;
}

export function EmergencyButton({
  communityId,
  lots,
  initial,
}: {
  communityId: string;
  lots: PortalLot[];
  initial: Emergency[];
}) {
  const id = useId();
  const base = `/communities/${communityId}/emergencies`;
  const { data, refresh } = useLive<Emergency[]>(`${base}/mine`, initial, POLL_MS);
  const [lotId, setLotId] = useState(lots[0].lotId);
  const [kind, setKind] = useState<EmergencyKind | null>(null);
  const [note, setNote] = useState('');
  const send = useSubmit();
  const cancel = useSubmit();
  const lot = lots.find((l) => l.lotId === lotId) ?? lots[0];
  const active = data.filter((e) => e.state !== 'closed');
  const past = data.filter((e) => e.state === 'closed');

  const raise = () =>
    send.run(async () => {
      await api('POST', base, { lotId: lot.lotId, kind, note });
      setKind(null);
      setNote('');
      await refresh();
    });

  const withdraw = (emergency: Emergency) =>
    cancel.run(async () => {
      await api('POST', `${base}/${emergency.id}/cancel`);
      await refresh();
    });

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Emergencia</h1>
          <p>
            Avisale a la guardia del barrio que necesitás ayuda en tu UF. Si es grave, llamá también al 107 (emergencias
            médicas), al 911 (policía) o al 100 (bomberos).
          </p>
        </div>
      </div>

      {active.map((emergency) => (
        <section
          key={emergency.id}
          className={`emergencia ${emergency.state}`}
          aria-label="Tu aviso a la guardia"
          role="status"
        >
          <div className="emergencia-cabeza">
            <h2>
              {EMERGENCY_KIND_LABEL[emergency.kind]} en la UF {emergency.lotCode}
            </h2>
          </div>
          <p>
            <strong>{statusText(emergency)}</strong>
          </p>
          <p className="apagado">Avisó {emergency.raisedByName}.</p>
          <ConfirmButton
            label="Fue sin querer: cancelar el aviso"
            confirmLabel="Sí, cancelar el aviso"
            disabled={cancel.pending}
            onConfirm={() => void withdraw(emergency)}
          />
          <ErrorNote message={cancel.error} />
        </section>
      ))}

      {active.length === 0 && (
        <section className="ficha boton-emergencia" aria-labelledby={`${id}-titulo`}>
          <h2 id={`${id}-titulo`}>¿Qué pasa?</h2>
          {lots.length > 1 && (
            <fieldset className="opciones">
              <legend>En qué UF</legend>
              {lots.map((option) => (
                <label key={option.lotId}>
                  <input type="radio" checked={option.lotId === lotId} onChange={() => setLotId(option.lotId)} />
                  UF {option.code}
                </label>
              ))}
            </fieldset>
          )}
          {kind === null ? (
            <div className="tipos-emergencia">
              {KINDS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`tipo-emergencia ${option}`}
                  onClick={() => setKind(option)}
                >
                  {EMERGENCY_KIND_LABEL[option]}
                </button>
              ))}
            </div>
          ) : (
            <form
              className="ficha-campos"
              onSubmit={(event) => {
                event.preventDefault();
                void raise();
              }}
            >
              <p className="emergencia-confirmar">
                Vas a avisar a la guardia: <strong>{EMERGENCY_KIND_LABEL[kind]}</strong> en la UF {lot.code}.
              </p>
              <div className="campo">
                <label htmlFor={`${id}-nota`}>Algo que tenga que saber la guardia (opcional)</label>
                <input
                  id={`${id}-nota`}
                  maxLength={300}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Por ejemplo: entren por el portón de atrás"
                />
              </div>
              <ErrorNote message={send.error} />
              <span className="acciones">
                <button type="submit" className="boton grande urgente" disabled={send.pending}>
                  {send.pending ? 'Avisando…' : 'Avisar a la guardia'}
                </button>
                <button type="button" className="boton secundario" onClick={() => setKind(null)}>
                  Volver
                </button>
              </span>
            </form>
          )}
        </section>
      )}

      {past.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-anteriores`}>
          <h2 id={`${id}-anteriores`}>Avisos anteriores</h2>
          <ul className="emergencias-anteriores" aria-label="Avisos anteriores">
            {past.map((emergency) => (
              <li key={emergency.id}>
                <strong>
                  {EMERGENCY_KIND_LABEL[emergency.kind]} en la UF {emergency.lotCode}
                </strong>
                <span className="apagado">
                  {formatDayTime(emergency.createdAt)} · {EMERGENCY_OUTCOME_LABEL[emergency.outcome!]}
                  {emergency.outcome !== 'cancelled' && emergency.closingNotes && `: ${emergency.closingNotes}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
