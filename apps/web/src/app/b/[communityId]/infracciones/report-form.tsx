'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { INFRACTION_CATEGORY_LABEL, formatDayTime } from '@/lib/labels';
import type { Infraction, InfractionCategory } from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const CATEGORIES = Object.entries(INFRACTION_CATEGORY_LABEL) as [InfractionCategory, string][];
/** La hora de ahora para el campo de fecha y hora del navegador (AAAA-MM-DDTHH:MM, hora local). */
const nowLocal = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/** El acta: contra qué UF, qué pasó, cuándo y dónde. */
export function ReportForm({ communityId, lots }: { communityId: string; lots: { id: string; code: string }[] }) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [now] = useState(nowLocal);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void form.run(async () => {
      setNotice(null);
      const when = text(data, 'occurredAt');
      const made = await api<Infraction>('POST', `/communities/${communityId}/infractions`, {
        lotId: text(data, 'lotId'),
        category: text(data, 'category'),
        occurredAt: when ? new Date(when).toISOString() : '',
        place: text(data, 'place'),
        plate: text(data, 'plate'),
        description: text(data, 'description'),
      });
      setNotice(
        `Labraste el acta contra la UF ${made.lotCode} por ${INFRACTION_CATEGORY_LABEL[made.category].toLowerCase()}, ` +
          `del ${formatDayTime(made.occurredAt)}. La UF la ve en su portal.`,
      );
      element.reset();
      router.refresh();
    });
  }

  return (
    <form className="ficha seccion" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Labrar un acta</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      {lots.length === 0 ? (
        <p className="vacio">Todavía no hay UF cargadas en el padrón.</p>
      ) : (
        <div className="ficha-campos">
          <div className="ficha-fila">
            <div className="campo angosto">
              <label htmlFor={`${id}-uf`}>UF</label>
              <select id={`${id}-uf`} name="lotId" required defaultValue="">
                <option value="" disabled>
                  Elegí la UF
                </option>
                {lots.map((l) => (
                  <option key={l.id} value={l.id}>
                    UF {l.code}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo">
              <label htmlFor={`${id}-tipo`}>Tipo</label>
              <select id={`${id}-tipo`} name="category" defaultValue="noise">
                {CATEGORIES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo">
              <label htmlFor={`${id}-cuando`}>Cuándo pasó</label>
              <input
                id={`${id}-cuando`}
                type="datetime-local"
                name="occurredAt"
                required
                defaultValue={now}
                max={now}
              />
            </div>
          </div>
          <div className="ficha-fila">
            <div className="campo">
              <label htmlFor={`${id}-lugar`}>Dónde (opcional)</label>
              <input id={`${id}-lugar`} name="place" maxLength={120} placeholder="Por ejemplo: frente a la UF" />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-patente`}>Patente (opcional)</label>
              <input id={`${id}-patente`} name="plate" maxLength={12} autoCapitalize="characters" />
            </div>
          </div>
          <div className="campo">
            <label htmlFor={`${id}-que`}>Qué pasó</label>
            <textarea id={`${id}-que`} name="description" required maxLength={2000} rows={3} />
          </div>
          <ErrorNote message={form.error} />
          <div className="acciones">
            <button type="submit" className="boton" disabled={form.pending}>
              {form.pending ? 'Labrando…' : 'Labrar el acta'}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
