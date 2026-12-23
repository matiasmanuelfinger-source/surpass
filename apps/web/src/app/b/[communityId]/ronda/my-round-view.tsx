'use client';

import { useId, useRef, useState } from 'react';
import { CameraScan } from '@/components/camera-scan';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatTime } from '@/lib/labels';
import type { PatrolRound, PatrolRoute } from '@/lib/types';

const pointsText = (n: number) => (n === 1 ? '1 punto' : `${n} puntos`);

/**
 * La ronda de quien la hace. La ronda en curso vive en el estado de la pantalla: cada marca
 * devuelve la ronda como quedó, así se ve al instante sin volver a cargar la página.
 */
export function MyRoundView({
  communityId,
  routes,
  initial,
  shiftCard,
  schedule,
}: {
  communityId: string;
  routes: PatrolRoute[];
  initial: PatrolRound | null;
  /** El turno del rondín, si lo toma desde acá. */
  shiftCard?: React.ReactNode;
  /** Las rondas programadas de hoy, para saber cuál toca. */
  schedule?: React.ReactNode;
}) {
  const id = useId();
  const base = `/communities/${communityId}/patrols`;
  const [round, setRound] = useState<PatrolRound | null>(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useSubmit();

  function start(routeId: string) {
    void action.run(async () => {
      setNotice(null);
      setRound(await api<PatrolRound>('POST', base, { routeId }));
    });
  }

  const markForm = useRef<HTMLFormElement>(null);

  function mark(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!round) return;
    const element = event.currentTarget;
    const code = String(new FormData(element).get('code') ?? '');
    void action.run(async () => {
      setNotice(null);
      const next = await api<PatrolRound>('POST', `${base}/${round.id}/scans`, { code });
      // Si mientras tanto ya escribió (o leyó con el lector) el código siguiente, no se lo borramos.
      const input = element.elements.namedItem('code') as HTMLInputElement | null;
      if (input && input.value === code) input.value = '';
      if (next.status === 'completed') {
        setNotice(`Ronda completa: pasaste por los ${next.total} puntos.`);
        setRound(null);
        return;
      }
      const marked = next.points.find(
        (p) => p.scannedAt && !round.points.find((q) => q.checkpointId === p.checkpointId)?.scannedAt,
      );
      setNotice(marked ? `Marcaste ${marked.name}.` : null);
      setRound(next);
    });
  }

  function end(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!round) return;
    const note = String(new FormData(event.currentTarget).get('note') ?? '').trim();
    void action.run(async () => {
      const done = await api<PatrolRound>('POST', `${base}/${round.id}/end`, { note });
      const missing = done.total - done.scanned;
      setNotice(
        missing === 0
          ? 'Terminaste la ronda.'
          : `Terminaste la ronda. ${missing === 1 ? 'Faltó 1 punto' : `Faltaron ${missing} puntos`}.`,
      );
      setRound(null);
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Mi ronda</h1>
          <p>Al pasar por cada punto, leé el QR con la cámara o el lector, o escribí el código que figura en la hoja.</p>
        </div>
      </div>

      {shiftCard}
      {schedule}

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <ErrorNote message={action.error} />

      {round ? (
        <section className="seccion" aria-labelledby={`${id}-ronda`}>
          <div className="obra-cabeza">
            <h2 id={`${id}-ronda`}>{round.routeName}</h2>
            <span className="etiqueta dorada">
              {round.scanned} de {pointsText(round.total)}
            </span>
            {round.late && <span className="etiqueta roja">Pasaste los {round.maxMinutes} minutos</span>}
          </div>
          <p className="apagado">
            Empezaste a las {formatTime(round.startedAt)}. Tenés {round.maxMinutes} minutos para hacerla.
          </p>

          <form ref={markForm} className="ficha" aria-labelledby={`${id}-marcar`} onSubmit={mark}>
            <h3 id={`${id}-marcar`}>Marcar un punto</h3>
            <div className="ficha-campos">
              <div className="ficha-fila">
                <div className="campo">
                  <label htmlFor={`${id}-codigo`}>Código del punto</label>
                  <input
                    id={`${id}-codigo`}
                    name="code"
                    required
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="characters"
                    enterKeyHint="done"
                    spellCheck={false}
                    placeholder="PC K7QM 2XPA"
                    maxLength={40}
                  />
                </div>
                <div className="campo angosto al-pie acciones">
                  <button type="submit" className="boton" disabled={action.pending}>
                    Marcar el punto
                  </button>
                </div>
              </div>
              <CameraScan
                label="Leer el QR con la cámara"
                onCode={(code) => {
                  const form = markForm.current;
                  const input = form?.elements.namedItem('code') as HTMLInputElement | null;
                  if (!form || !input) return;
                  input.value = code;
                  form.requestSubmit();
                }}
              />
            </div>
          </form>

          <ol className="puntos-ronda" aria-label="Puntos de la ronda">
            {round.points.map((p) => (
              <li key={p.checkpointId} className={p.scannedAt ? 'marcado' : undefined}>
                <strong>{p.name}</strong>
                <span className="apagado">{p.scannedAt ? `Marcado a las ${formatTime(p.scannedAt)}` : 'Falta'}</span>
              </li>
            ))}
          </ol>

          <form className="ficha" aria-labelledby={`${id}-terminar`} onSubmit={end}>
            <h3 id={`${id}-terminar`}>Terminar la ronda antes</h3>
            <div className="ficha-campos">
              <div className="campo">
                <label htmlFor={`${id}-motivo`}>Motivo</label>
                <textarea
                  id={`${id}-motivo`}
                  name="note"
                  rows={2}
                  maxLength={300}
                  placeholder="Por qué no pasaste por todos los puntos"
                />
              </div>
              <div className="acciones">
                <button type="submit" className="boton secundario" disabled={action.pending}>
                  Terminar la ronda
                </button>
              </div>
            </div>
          </form>
        </section>
      ) : routes.length === 0 ? (
        <div className="vacio">
          <strong>Todavía no hay recorridos</strong>
          Pedile al jefe de seguridad que arme los puntos de control y los recorridos.
        </div>
      ) : (
        <section className="seccion" aria-labelledby={`${id}-elegir`}>
          <h2 id={`${id}-elegir`}>Elegí el recorrido</h2>
          {routes.map((r) => (
            <article key={r.id} className="obra punto" aria-label={`Recorrido ${r.name}`}>
              <div className="obra-cabeza">
                <h3>{r.name}</h3>
                <span className="apagado">
                  {pointsText(r.checkpoints.length)}, hasta {r.maxMinutes} minutos
                </span>
              </div>
              <p>{r.checkpoints.map((p) => p.name).join(', ')}</p>
              <div className="acciones">
                <button type="button" className="boton" disabled={action.pending} onClick={() => start(r.id)}>
                  Empezar la ronda
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </>
  );
}
