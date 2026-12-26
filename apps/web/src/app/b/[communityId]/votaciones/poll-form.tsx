'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote, DayAndHour } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  MAJORITY_BASE_LABEL,
  POLL_KIND_LABEL,
  POLL_MAJORITY_LABEL,
  POLL_WEIGHTING_LABEL,
  formatDayTime,
  parseDecimal,
} from '@/lib/labels';
import type { MajorityBase, Poll, PollKind, PollMajority, PollWeighting } from '@/lib/types';

const MAX_OPTIONS = 10;
/** Una fecha y hora del navegador (AAAA-MM-DDTHH:MM, hora local) a tantos días de hoy. */
const localIn = (days: number, hour?: number) => {
  const at = new Date(Date.now() + days * 86_400_000);
  if (hour !== undefined) at.setHours(hour, 0, 0, 0);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/** Publicar: la pregunta, cómo se vota, las opciones y hasta cuándo. */
export function PollForm({ communityId }: { communityId: string }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [options, setOptions] = useState(['Sí', 'No']);
  const [kind, setKind] = useState<PollKind>('per_unit');
  const [notice, setNotice] = useState<string | null>(null);
  const [defaults] = useState(() => ({ closes: localIn(7, 20), min: localIn(0), max: localIn(90) }));

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    const closes = String(data.get('closesAt') ?? '');
    const quorumText = String(data.get('quorumPercent') ?? '').trim();
    const quorum = quorumText === '' ? null : parseDecimal(quorumText);
    if (quorum !== null && Number.isNaN(quorum)) {
      form.setError('Escribí el quórum como un número, por ejemplo 50.');
      return;
    }
    void form.run(async () => {
      setNotice(null);
      const made = await api<Poll>('POST', `/communities/${communityId}/polls`, {
        title: String(data.get('title') ?? ''),
        description: String(data.get('description') ?? ''),
        kind,
        ...(kind === 'per_unit'
          ? {
              weighting: String(data.get('weighting') ?? 'unit') as PollWeighting,
              quorumPercent: quorum,
              majority: String(data.get('majority') ?? 'plurality') as PollMajority,
              majorityBase: String(data.get('majorityBase') ?? 'votes') as MajorityBase,
            }
          : {}),
        options: options.map((o) => o.trim()),
        closesAt: closes ? new Date(closes).toISOString() : '',
      });
      setNotice(
        `Publicaste «${made.title}». Los vecinos la ven en su portal hasta el ${formatDayTime(made.closesAt)}.`,
      );
      element.reset();
      setOptions(['Sí', 'No']);
      setKind('per_unit');
      router.refresh();
    });
  }

  return (
    <form className="ficha seccion" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Publicar una votación</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <div className="ficha-campos">
        <div className="campo">
          <label htmlFor={`${id}-pregunta`}>Pregunta</label>
          <input id={`${id}-pregunta`} name="title" required maxLength={200} placeholder="¿Techamos la pileta?" />
        </div>
        <div className="campo">
          <label htmlFor={`${id}-detalle`}>Detalle (opcional)</label>
          <textarea id={`${id}-detalle`} name="description" maxLength={2000} rows={2} />
        </div>
        <fieldset className="opciones">
          <legend>Cómo se vota</legend>
          {(Object.entries(POLL_KIND_LABEL) as [PollKind, string][]).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
              {label}
            </label>
          ))}
        </fieldset>
        {kind === 'per_unit' && (
          <>
            <fieldset className="opciones">
              <legend>Cuánto cuenta cada voto</legend>
              {(Object.entries(POLL_WEIGHTING_LABEL) as [PollWeighting, string][]).map(([value, label]) => (
                <label key={value}>
                  <input type="radio" name="weighting" value={value} defaultChecked={value === 'unit'} />
                  {label}
                </label>
              ))}
            </fieldset>
            <div className="campo angosto">
              <label htmlFor={`${id}-quorum`}>Quórum en % (opcional)</label>
              <input id={`${id}-quorum`} name="quorumPercent" inputMode="decimal" placeholder="50" />
              <small className="apagado">
                Qué parte de las UF (o del coeficiente o la superficie) tiene que votar para que el resultado valga.
              </small>
            </div>
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-mayoria`}>Mayoría para ganar</label>
                <select id={`${id}-mayoria`} name="majority" defaultValue="plurality">
                  {(Object.entries(POLL_MAJORITY_LABEL) as [PollMajority, string][]).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo">
                <label htmlFor={`${id}-sobre`}>Contada sobre</label>
                <select id={`${id}-sobre`} name="majorityBase" defaultValue="votes">
                  {(Object.entries(MAJORITY_BASE_LABEL) as [MajorityBase, string][]).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label.replace(/^de /, '')}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <small className="apagado">
              Para cambiar el reglamento o hacer una obra grande se suele pedir dos tercios. Sobre todas las UF
              habilitadas, las que no votan cuentan en contra.
            </small>
          </>
        )}
        <fieldset className="votacion-opciones">
          <legend>Opciones</legend>
          {options.map((value, i) => (
            <div className="ficha-fila" key={i}>
              <div className="campo">
                <label htmlFor={`${id}-opcion-${i}`}>Opción {i + 1}</label>
                <input
                  id={`${id}-opcion-${i}`}
                  value={value}
                  required
                  maxLength={120}
                  onChange={(e) => setOptions(options.map((o, j) => (j === i ? e.target.value : o)))}
                />
              </div>
              {options.length > 2 && (
                <button
                  type="button"
                  className="boton chico secundario al-pie"
                  onClick={() => setOptions(options.filter((_, j) => j !== i))}
                >
                  Quitar la opción {i + 1}
                </button>
              )}
            </div>
          ))}
          {options.length < MAX_OPTIONS && (
            <button type="button" className="boton chico secundario" onClick={() => setOptions([...options, ''])}>
              Sumar una opción
            </button>
          )}
        </fieldset>
        <DayAndHour label="Cierra" name="closesAt" defaultValue={defaults.closes} min={defaults.min} max={defaults.max} />
        <ErrorNote message={form.error} />
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending}>
            {form.pending ? 'Publicando…' : 'Publicar la votación'}
          </button>
        </div>
      </div>
    </form>
  );
}
