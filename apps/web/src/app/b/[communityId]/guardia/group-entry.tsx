'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { ApiError, api, useSubmit } from '@/lib/client';
import type { Movement } from '@/lib/types';

/** Alguien sumado al grupo: con qué entra (padrón, invitación, obra) y a qué UF va. */
export interface GroupMember {
  key: string;
  fullName: string;
  lotCode: string;
  /** Lo que se manda a la API para su ingreso, sin patente ni vehículo. */
  entry: Record<string, unknown>;
}

/**
 * Ingreso de varios juntos: un auto con varios, una cuadrilla. La guardia los busca y los suma; la
 * patente va con el primero, que maneja. Entran todos o ninguno, y si uno no puede se dice quién.
 */
export function GroupTray({
  communityId,
  members,
  method,
  onRemove,
  onCancel,
  onDone,
}: {
  communityId: string;
  members: GroupMember[];
  method: 'manual' | 'dni_scan';
  onRemove: (key: string) => void;
  onCancel: () => void;
  onDone: (message: string) => void;
}) {
  const { pending, error, run, setError } = useSubmit();
  const [arrival, setArrival] = useState<'foot' | 'vehicle'>('foot');
  const [plate, setPlate] = useState('');
  const [vehicle, setVehicle] = useState('');

  function register() {
    if (members.length === 0) return setError('Buscá a cada uno y sumalo al grupo.');
    if (arrival === 'vehicle' && plate.trim() === '') return setError('Cargá la patente del vehículo.');
    void run(async () => {
      try {
        const done = await api<Movement[]>('POST', `/communities/${communityId}/movements/entries/batch`, {
          entries: members.map((member, index) => ({
            ...member.entry,
            method,
            ...(index === 0 && arrival === 'vehicle' ? { plate, vehicle } : {}),
          })),
        });
        onDone(
          `Ingreso registrado de ${done.length === 1 ? '1 persona' : `${done.length} juntos`}: ${done
            .map((m) => m.fullName)
            .join(', ')}.`,
        );
      } catch (err) {
        const index = err instanceof ApiError ? (err.detail as { index?: number } | null)?.index : undefined;
        if (typeof index === 'number' && members[index]) {
          throw new Error(`No entró nadie. ${members[index].fullName}: ${(err as ApiError).message}`);
        }
        throw err;
      }
    });
  }

  return (
    <section className="ficha grupo" aria-labelledby="grupo-titulo">
      <h2 id="grupo-titulo">
        Entran juntos <span className="cuenta">{members.length}</span>
      </h2>
      {members.length === 0 ? (
        <p className="apagado">Buscá a cada uno y tocá «Sumar al grupo». Entran del padrón, con invitación o de una obra.</p>
      ) : (
        <ol className="lista-grupo">
          {members.map((member, index) => (
            <li key={member.key}>
              <span>
                <strong>{member.fullName}</strong> <span className="apagado">UF {member.lotCode}</span>
                {index === 0 && arrival === 'vehicle' && <span className="etiqueta">Maneja</span>}
              </span>
              <button
                type="button"
                className="boton chico secundario"
                aria-label={`Sacar a ${member.fullName} del grupo`}
                onClick={() => onRemove(member.key)}
              >
                Sacar
              </button>
            </li>
          ))}
        </ol>
      )}
      <fieldset className="opciones fichas">
        <legend>Cómo llegan</legend>
        <label>
          <input type="radio" name="grupo-llega" checked={arrival === 'foot'} onChange={() => setArrival('foot')} />A pie
        </label>
        <label>
          <input type="radio" name="grupo-llega" checked={arrival === 'vehicle'} onChange={() => setArrival('vehicle')} />
          En un vehículo
        </label>
      </fieldset>
      {arrival === 'vehicle' && (
        <div className="ficha-fila">
          <label className="campo angosto">
            <span>Patente</span>
            <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} maxLength={10} autoCapitalize="characters" />
          </label>
          <label className="campo">
            <span>Marca, modelo y color</span>
            <input value={vehicle} onChange={(e) => setVehicle(e.target.value)} maxLength={80} />
          </label>
          <small className="fila-entera">La patente queda con el primero de la lista, que maneja.</small>
        </div>
      )}
      <div className="acciones">
        <button type="button" className="boton dorado" disabled={pending || members.length === 0} onClick={register}>
          {pending ? 'Registrando…' : `Registrar ingreso de ${members.length === 1 ? '1 persona' : `${members.length} juntos`}`}
        </button>
        <button type="button" className="boton secundario" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <ErrorNote message={error} />
    </section>
  );
}
