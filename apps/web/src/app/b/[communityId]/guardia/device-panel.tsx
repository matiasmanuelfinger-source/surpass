'use client';

/** Minutos en que una lectura se puede asistir; la API dice lo mismo (`ASSIST_WINDOW_MINUTES`). */
const ASSIST_MINUTES = 15;

import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { DEVICE_KIND_LABEL, DIRECTION_LABEL, READ_DECISION_LABEL, READ_DECISION_TAG, formatTime } from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Device, DeviceKind, DeviceRead } from '@/lib/types';

/** Lo que se abre a mano: un equipo, o una barrera (un canal) de un relé. */
interface Opening {
  device: Device;
  channel: number | null;
  name: string;
}

/** Cuántas lecturas muestra el puesto: las últimas, la más nueva arriba. */
const SHOWN = 6;

/** Qué es cada equipo en la portería: el carril por la patente o el TAG, el facial por la cara. */
const LANE_KIND: Record<DeviceKind, string> = {
  plate_camera: 'Carril',
  tag_reader: 'Carril',
  face_terminal: 'Facial',
};

/**
 * Carriles y faciales del puesto: cada equipo con lo último que leyó y su barrera, y lo que van leyendo (cada 3 segundos), lo que decidió SurPass con cada
 * lectura y la apertura a mano de la barrera, con motivo. Una lectura que decide el guardia se
 * busca en un toque.
 */
export function DevicePanel({
  communityId,
  devices,
  onAssist,
}: {
  communityId: string;
  devices: Device[];
  /** Completar el movimiento desde una lectura que quedó para la guardia («Asistir»). */
  onAssist: (read: DeviceRead) => void;
}) {
  const id = useId();
  const base = `/communities/${communityId}`;
  const reads = useLive<DeviceRead[]>(`${base}/guard/device-reads`, [], 3000, { immediate: true });
  const action = useSubmit();
  const [opening, setOpening] = useState<Opening | null>(null);
  const readers = devices.filter((d) => d.kind !== 'barrier_relay');
  const barriers = devices.flatMap((d) =>
    d.kind === 'barrier_relay'
      ? (d.channelNames ?? []).map((name, i) => ({ device: d, channel: i + 1, name }))
      : [],
  );
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  function open(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!opening) return;
    const { device, channel, name } = opening;
    void action.run(async () => {
      await api('POST', `${base}/devices/${device.id}/open`, {
        reason: reason.trim(),
        ...(channel ? { channel } : {}),
      });
      setNotice(`Se mandó la orden de abrir: ${name}.`);
      setOpening(null);
      setReason('');
    });
  }

  /** Lo último que leyó cada equipo: lo que trae la lista que se actualiza o, al abrir, lo que vino con el equipo. */
  const lastOf = (device: Device) => {
    const read = reads.data.find((r) => r.deviceId === device.id);
    if (read) return { value: read.fullName ?? read.value, decision: read.decision, readAt: read.readAt };
    return device.lastRead;
  };

  return (
    <section aria-labelledby={`${id}-titulo`}>
      <h2 id={`${id}-titulo`}>Carriles y faciales</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <ul className="carriles" aria-label="Equipos del puesto">
        {readers.map((device) => {
          const last = lastOf(device);
          return (
            <li key={device.id} className={last ? `carril ${READ_DECISION_TAG[last.decision]}` : 'carril'}>
              <div>
                <strong>{device.name}</strong>
                <span className="apagado">
                  {LANE_KIND[device.kind as DeviceKind]} de {DIRECTION_LABEL[device.direction ?? 'entry'].toLowerCase()} ·{' '}
                  {DEVICE_KIND_LABEL[device.kind]}
                  {device.relay && ` · abre ${device.relay.channelName}`}
                </span>
                {!device.agentOnline && (
                  <span className="etiqueta roja">Sin conexión con el agente: no abre solo</span>
                )}
                {last ? (
                  <span>
                    <span className={`etiqueta ${READ_DECISION_TAG[last.decision]}`}>{READ_DECISION_LABEL[last.decision]}</span>{' '}
                    {last.value} <span className="apagado">a las {formatTime(last.readAt)}</span>
                  </span>
                ) : (
                  <span className="apagado">Todavía no leyó nada.</span>
                )}
              </div>
              {opening?.device.id !== device.id && (
                <button
                  type="button"
                  className="boton chico secundario"
                  onClick={() => {
                    setNotice(null);
                    setOpening({ device, channel: null, name: device.name });
                  }}
                >
                  Abrir {device.name}
                </button>
              )}
            </li>
          );
        })}
        {barriers.map((b) => (
          <li key={`${b.device.id}:${b.channel}`} className="carril">
            <div>
              <strong>{b.name}</strong>
              <span className="apagado">
                Barrera · {b.device.name}, canal {b.channel}
              </span>
              {!b.device.agentOnline && (
                <span className="etiqueta roja">Sin conexión con el agente: no se puede abrir desde acá</span>
              )}
            </div>
            {!(opening?.device.id === b.device.id && opening.channel === b.channel) && (
              <button
                type="button"
                className="boton chico secundario"
                onClick={() => {
                  setNotice(null);
                  setOpening(b);
                }}
              >
                Abrir {b.name}
              </button>
            )}
          </li>
        ))}
      </ul>
      {reads.data.length > 0 && (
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
              {read.assisted ? (
                <span className="etiqueta verde">
                  {read.direction === 'entry' ? 'Entró' : 'Salió'} {read.assisted.fullName}
                </span>
              ) : (
                read.decision === 'guard' &&
                Date.now() - new Date(read.readAt).getTime() < ASSIST_MINUTES * 60_000 && (
                  <button
                    type="button"
                    className="boton chico dorado"
                    aria-label={`Asistir la lectura ${read.value}`}
                    onClick={() => onAssist(read)}
                  >
                    Asistir
                  </button>
                )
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
      ) : null}
    </section>
  );
}
