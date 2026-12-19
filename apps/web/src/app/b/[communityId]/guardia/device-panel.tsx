'use client';

import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { DIRECTION_LABEL, READ_DECISION_LABEL, READ_DECISION_TAG, formatTime } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Device, DeviceRead } from '@/lib/types';

/** Cuántas lecturas muestra el puesto: las últimas, la más nueva arriba. */
const SHOWN = 6;

/**
 * Los equipos del puesto: lo que van leyendo (cada 3 segundos), lo que decidió SurPass con cada
 * lectura y la apertura a mano de la barrera, con motivo. Una lectura que decide el guardia se
 * busca en un toque.
 */
export function DevicePanel({
  communityId,
  devices,
  onSearch,
}: {
  communityId: string;
  devices: Device[];
  onSearch: (value: string) => void;
}) {
  const id = useId();
  const base = `/communities/${communityId}`;
  const reads = useLive<DeviceRead[]>(`${base}/guard/device-reads`, [], 3000, { immediate: true });
  const action = useSubmit();
  const [opening, setOpening] = useState<Device | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  function open(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!opening) return;
    const device = opening;
    void action.run(async () => {
      await api('POST', `${base}/devices/${device.id}/open`, { reason: reason.trim() });
      setNotice(`Se mandó la orden de abrir: ${device.name}.`);
      setOpening(null);
      setReason('');
    });
  }

  return (
    <section aria-labelledby={`${id}-titulo`}>
      <h2 id={`${id}-titulo`}>Equipos del puesto</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      {reads.data.length === 0 ? (
        <p className="apagado">Los equipos de este puesto todavía no leyeron nada.</p>
      ) : (
        <ol className="adentro lecturas-equipos" aria-label="Lecturas de los equipos">
          {reads.data.slice(0, SHOWN).map((read) => (
            <li key={read.id}>
              <div>
                <strong>
                  <span className={`etiqueta ${READ_DECISION_TAG[read.decision]}`}>
                    {READ_DECISION_LABEL[read.decision]}
                  </span>
                  {read.fullName ?? read.value}
                </strong>
                <span className="apagado">
                  {formatTime(read.readAt)} · {read.deviceName} ({DIRECTION_LABEL[read.direction].toLowerCase()})
                  {read.fullName && ` · ${read.value}`}
                  {read.lotCode && ` · UF ${read.lotCode}`}
                </span>
                {read.decision !== 'opened' && read.decision !== 'repeat' && (
                  <span className="apagado">{read.reason}</span>
                )}
              </div>
              {read.decision === 'guard' && (
                <button
                  type="button"
                  className="boton chico dorado"
                  aria-label={`Buscar ${read.value}`}
                  onClick={() => onSearch(read.value)}
                >
                  Buscar
                </button>
              )}
            </li>
          ))}
        </ol>
      )}

      {opening ? (
        <form className="cierre" aria-label={`Abrir ${opening.name}`} onSubmit={open}>
          <div className="campo">
            <label htmlFor={`${id}-motivo`}>Por qué abrís {opening.name}</label>
            <input
              id={`${id}-motivo`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              required
              placeholder="Ambulancia, falla del equipo, visita autorizada"
            />
          </div>
          <ErrorNote message={action.error} />
          <div className="acciones">
            <button type="submit" className="boton chico" disabled={action.pending || reason.trim() === ''}>
              Abrir la barrera
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setOpening(null)}>
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="acciones">
          {devices.map((device) => (
            <button
              key={device.id}
              type="button"
              className="boton chico secundario"
              onClick={() => {
                setNotice(null);
                setOpening(device);
              }}
            >
              Abrir {device.name}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
