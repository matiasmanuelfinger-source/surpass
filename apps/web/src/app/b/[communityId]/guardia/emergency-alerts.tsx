'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { EMERGENCY_KIND_LABEL, formatTime } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Emergency } from '@/lib/types';

/** Una emergencia no puede esperar: el puesto pregunta cada 3 segundos. */
const POLL_MS = 3000;

/** Un pitido corto cuando llega una emergencia nueva. Si el navegador no deja, queda solo el cartel. */
function beep() {
  try {
    const Context =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    const audio = new Context();
    const tone = audio.createOscillator();
    tone.frequency.value = 880;
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.4);
    tone.onended = () => void audio.close();
  } catch {
    // Sin sonido no se pierde nada: el cartel rojo sigue arriba de todo.
  }
}

/** Emergencias avisadas desde el portal, arriba de todo en el puesto, hasta que alguien las cierra. */
export function EmergencyAlerts({ communityId, initial }: { communityId: string; initial: Emergency[] }) {
  const base = `/communities/${communityId}/guard/emergencies`;
  const { data, refresh } = useLive<Emergency[]>(base, initial, POLL_MS);
  const seen = useRef(new Set(initial.map((e) => e.id)));

  useEffect(() => {
    const fresh = data.filter((e) => !seen.current.has(e.id));
    for (const e of fresh) seen.current.add(e.id);
    if (fresh.some((e) => e.state === 'open')) beep();
  }, [data]);

  if (data.length === 0) return null;
  return (
    <div className="emergencias-puesto">
      {data.map((emergency) => (
        <EmergencyCard key={emergency.id} emergency={emergency} base={base} onChange={refresh} />
      ))}
    </div>
  );
}

function EmergencyCard({
  emergency,
  base,
  onChange,
}: {
  emergency: Emergency;
  base: string;
  onChange: () => Promise<void>;
}) {
  const id = useId();
  const action = useSubmit();
  const [closing, setClosing] = useState(false);
  const [outcome, setOutcome] = useState<'attended' | 'false_alarm'>('attended');
  const [notes, setNotes] = useState('');
  const title = `${EMERGENCY_KIND_LABEL[emergency.kind]} en la UF ${emergency.lotCode}`;

  const acknowledge = () =>
    action.run(async () => {
      await api('POST', `${base}/${emergency.id}/acknowledge`);
      await onChange();
    });
  const close = (event: React.FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await api('POST', `${base}/${emergency.id}/close`, { outcome, notes });
      await onChange();
    });
  };

  return (
    <section className={`emergencia ${emergency.state}`} role="alert" aria-labelledby={`${id}-titulo`}>
      <div className="emergencia-cabeza">
        <h2 id={`${id}-titulo`}>{title}</h2>
        <span className="emergencia-hora">{formatTime(emergency.createdAt)}</span>
      </div>
      <p>
        Avisó {emergency.raisedByName}
        {emergency.raisedByPhone && (
          <>
            {' '}
            · <a href={`tel:${emergency.raisedByPhone.replace(/[^\d+]/g, '')}`}>{emergency.raisedByPhone}</a>
          </>
        )}
      </p>
      {emergency.note && <p className="emergencia-nota">«{emergency.note}»</p>}

      {emergency.state === 'open' ? (
        <div className="acciones">
          <button
            type="button"
            className="boton grande urgente"
            disabled={action.pending}
            onClick={() => void acknowledge()}
          >
            Voy en camino
          </button>
        </div>
      ) : (
        <>
          <p>
            <strong>
              La está atendiendo {emergency.attendedByName} desde las {formatTime(emergency.attendedAt!)}.
            </strong>
          </p>
          {closing ? (
            <form className="ficha-campos" onSubmit={close}>
              <fieldset className="opciones">
                <legend>Cómo terminó</legend>
                <label>
                  <input type="radio" checked={outcome === 'attended'} onChange={() => setOutcome('attended')} />
                  Atendida
                </label>
                <label>
                  <input type="radio" checked={outcome === 'false_alarm'} onChange={() => setOutcome('false_alarm')} />
                  Falsa alarma
                </label>
              </fieldset>
              <div className="campo">
                <label htmlFor={`${id}-notas`}>Qué pasó</label>
                <textarea
                  id={`${id}-notas`}
                  rows={3}
                  maxLength={1000}
                  required
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              <span className="acciones">
                <button type="submit" className="boton" disabled={action.pending}>
                  Cerrar la emergencia
                </button>
                <button type="button" className="boton secundario" onClick={() => setClosing(false)}>
                  Volver
                </button>
              </span>
            </form>
          ) : (
            <div className="acciones">
              <button type="button" className="boton" onClick={() => setClosing(true)}>
                Terminó: cerrar la emergencia
              </button>
            </div>
          )}
        </>
      )}
      <ErrorNote message={action.error} />
    </section>
  );
}
