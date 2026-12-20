'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useId, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { CATEGORY_LABEL, REVIEW_FLAG_LABEL, basisText, formatDate, formatDocument, formatTime } from '@/lib/labels';
import { historyHref } from '@/lib/inside';
import { useLive } from '@/lib/live';
import type { Movement, MovementList, Shift } from '@/lib/types';

export function MovementsView({
  communityId,
  path,
  initial,
  shift,
  day,
  today,
  canCorrect,
}: {
  communityId: string;
  path: string;
  initial: MovementList;
  /** Turno del guardia que mira, cuando la lista es la de su turno. */
  shift?: Shift;
  /** Día que se está mirando, cuando quien mira ve todo el barrio. */
  day?: string;
  today?: string;
  canCorrect: boolean;
}) {
  const router = useRouter();
  // Un día pasado ya no cambia solo: no hace falta volver a pedirlo.
  const isLive = shift !== undefined || day === today;
  const { data, stale, refresh } = useLive<MovementList>(isLive ? path : null, initial, 5000);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const photoUrl = (movement: Movement) => `/api/backend/communities/${communityId}/movements/${movement.id}/photo`;

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>{shift ? 'Movimientos del turno' : 'Movimientos'}</h1>
          <p>
            {shift
              ? `Todo lo registrado en el barrio desde las ${formatTime(shift.startedAt)}, cuando tomaste ${shift.guardPostName}.`
              : `Ingresos y egresos del ${formatDate(day ?? '')} en todos los puestos.`}
          </p>
        </div>
        {day !== undefined && (
          <Link className="boton secundario" href={`/b/${communityId}/movimientos/historial`}>
            Historial de visitas
          </Link>
        )}
        {day !== undefined && (
          <div className="campo angosto">
            <label htmlFor="dia-movimientos">Día</label>
            <input
              id="dia-movimientos"
              type="date"
              defaultValue={day}
              max={today}
              onChange={(event) => {
                if (event.target.value) router.push(`?date=${event.target.value}`);
              }}
            />
          </div>
        )}
      </div>

      {stale && (
        <p className="aviso nota" role="status">
          Sin conexión con el servidor. Lo que ves puede estar desactualizado.
        </p>
      )}
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      {data.total > data.movements.length && (
        <p className="aviso nota">
          Se muestran los últimos {data.movements.length} de {data.total} movimientos.
        </p>
      )}

      {data.movements.length === 0 ? (
        <div className="vacio">
          <strong>{shift ? 'Todavía no hay movimientos en este turno' : 'No hay movimientos ese día'}</strong>
          Los ingresos y egresos aparecen acá apenas se registran en un puesto.
        </div>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Hora</th>
                <th>Movimiento</th>
                <th className="ancha">Persona</th>
                <th>UF</th>
                <th>Patente</th>
                <th>Autorización</th>
                <th>Puesto y guardia</th>
                <th className="fin">
                  <span className="solo-lectores">Foto y acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.movements.map((movement) => (
                <Fragment key={movement.id}>
                  <tr className={movement.voided ? 'anulado' : undefined}>
                    <td>
                      <time dateTime={movement.occurredAt}>{formatTime(movement.occurredAt)}</time>
                    </td>
                    <td>
                      <span className={`sentido ${movement.direction === 'entry' ? 'entro' : 'salio'}`}>
                        {movement.direction === 'entry' ? 'Entró' : 'Salió'}
                      </span>{' '}
                      <span className="apagado">{CATEGORY_LABEL[movement.category]}</span>
                    </td>
                    <td>
                      {day !== undefined && historyHref(communityId, movement) ? (
                        <Link href={historyHref(communityId, movement)!} title="Ver el historial de visitas">
                          <strong>{movement.fullName}</strong>
                        </Link>
                      ) : (
                        <strong>{movement.fullName}</strong>
                      )}
                      {movement.companions > 0 && <span className="apagado"> + {movement.companions}</span>}
                      {movement.documentNumber && (
                        <span className="apagado bloque">DNI {formatDocument(movement.documentNumber)}</span>
                      )}
                      {movement.voided && <span className="etiqueta roja">Anulado</span>}
                      {movement.recordedOffline && <span className="etiqueta dorada">Sin conexión</span>}
                      {movement.correction && !movement.voided && <span className="etiqueta dorada">Corregido</span>}
                      {movement.correction && (
                        <span className="apagado bloque">
                          {movement.correction.reason} ({movement.correction.by})
                        </span>
                      )}
                      {movement.notes && <span className="apagado bloque">{movement.notes}</span>}
                    </td>
                    <td>{movement.lotCode}</td>
                    <td>{movement.plate && <span className="patente">{movement.plate}</span>}</td>
                    <td>
                      {basisText(movement)}
                      {movement.reviewFlags.length > 0 && (
                        <span className="etiqueta roja bloque">
                          Revisar: {movement.reviewFlags.map((flag) => REVIEW_FLAG_LABEL[flag]).join(' y ')}
                        </span>
                      )}
                    </td>
                    <td>
                      {movement.guardPostName}
                      <span className="apagado bloque">{movement.guardName}</span>
                    </td>
                    <td className="fin">
                      <span className="acciones" style={{ justifyContent: 'flex-end', gap: '0.375rem' }}>
                        {movement.hasPhoto && (
                          <a href={photoUrl(movement)} target="_blank" rel="noreferrer" className="foto-mini">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={photoUrl(movement)} alt={`Foto de ${movement.fullName}`} loading="lazy" />
                          </a>
                        )}
                        {canCorrect && !movement.voided && editing !== movement.id && (
                          <button
                            type="button"
                            className="boton chico secundario"
                            aria-label={`Corregir el movimiento de ${movement.fullName}`}
                            onClick={() => {
                              setNotice(null);
                              setEditing(movement.id);
                            }}
                          >
                            Corregir
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                  {editing === movement.id && (
                    <tr>
                      <td colSpan={8} className="correccion-celda">
                        <CorrectionForm
                          communityId={communityId}
                          movement={movement}
                          onCancel={() => setEditing(null)}
                          onDone={(message) => {
                            setEditing(null);
                            setNotice(message);
                            void refresh();
                            router.refresh();
                          }}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.rejections.length > 0 && (
        <section className="seccion">
          <h2>Visitas rechazadas</h2>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Visita</th>
                  <th>UF</th>
                  <th>Rechazó</th>
                  <th>Puesto y guardia</th>
                </tr>
              </thead>
              <tbody>
                {data.rejections.map((rejection) => (
                  <tr key={rejection.id}>
                    <td>
                      <time dateTime={rejection.createdAt}>{formatTime(rejection.createdAt)}</time>
                    </td>
                    <td>
                      <strong>{rejection.visitorName}</strong>
                      {rejection.visitorDocument && (
                        <span className="apagado bloque">DNI {formatDocument(rejection.visitorDocument)}</span>
                      )}
                    </td>
                    <td>{rejection.lotCode}</td>
                    <td>
                      {rejection.answeredBy}
                      <span className="apagado bloque">{rejection.channel === 'portal' ? 'Desde el portal' : 'Por teléfono'}</span>
                    </td>
                    <td>
                      {rejection.guardPostName}
                      <span className="apagado bloque">{rejection.guardName}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

/** Corrige datos de un movimiento o lo anula. El original queda guardado; esto crea un registro nuevo. */
function CorrectionForm({
  communityId,
  movement,
  onDone,
  onCancel,
}: {
  communityId: string;
  movement: Movement;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [fullName, setFullName] = useState(movement.fullName);
  const [documentNumber, setDocumentNumber] = useState(movement.documentNumber ?? '');
  const [plate, setPlate] = useState(movement.plate ?? '');
  const [companions, setCompanions] = useState(String(movement.companions));
  const [reason, setReason] = useState('');
  const { pending, error, run, setError } = useSubmit();
  const url = `/communities/${communityId}/movements/${movement.id}/corrections`;

  const needsReason = () => {
    if (reason.trim().length >= 5) return false;
    setError('Escribí el motivo de la corrección.');
    return true;
  };

  function save() {
    if (needsReason()) return;
    const changes: Record<string, unknown> = {};
    if (fullName.trim() !== movement.fullName) changes.fullName = fullName;
    if (documentNumber.trim() !== (movement.documentNumber ?? '')) changes.documentNumber = documentNumber;
    if (plate.trim() !== (movement.plate ?? '')) changes.plate = plate;
    if (Number(companions) !== movement.companions) changes.companions = Number(companions);
    if (Object.keys(changes).length === 0) return setError('Cambiá algún dato, o anulá el movimiento.');
    void run(async () => {
      await api('POST', url, { reason, changes });
      onDone(`Corrección guardada. El registro original de ${movement.fullName} queda en el historial.`);
    });
  }

  function annul() {
    if (needsReason()) return;
    void run(async () => {
      await api('POST', url, { reason, void: true });
      onDone(`Movimiento de ${movement.fullName} anulado.`);
    });
  }

  return (
    <form
      className="formulario"
      aria-label={`Corregir el movimiento de ${movement.fullName}`}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="campo">
        <label htmlFor={`${id}-nombre`}>Nombre y apellido</label>
        <input id={`${id}-nombre`} value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={120} />
      </div>
      <div className="campo angosto">
        <label htmlFor={`${id}-documento`}>Documento</label>
        <input id={`${id}-documento`} value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} maxLength={20} />
      </div>
      <div className="campo angosto">
        <label htmlFor={`${id}-patente`}>Patente</label>
        <input id={`${id}-patente`} value={plate} onChange={(e) => setPlate(e.target.value)} maxLength={12} />
      </div>
      <div className="campo angosto">
        <label htmlFor={`${id}-acompanantes`}>Acompañantes</label>
        <input id={`${id}-acompanantes`} type="number" min={0} max={50} value={companions} onChange={(e) => setCompanions(e.target.value)} />
      </div>
      <div className="campo" style={{ flexBasis: '100%' }}>
        <label htmlFor={`${id}-motivo`}>Motivo de la corrección</label>
        <input id={`${id}-motivo`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      </div>
      <div className="acciones" style={{ flexBasis: '100%' }}>
        <button type="submit" className="boton" disabled={pending}>
          Guardar corrección
        </button>
        <ConfirmButton label="Anular el movimiento" confirmLabel="Sí, anular" onConfirm={annul} disabled={pending} />
        <button type="button" className="boton chico secundario" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <div style={{ flexBasis: '100%' }}>
        <ErrorNote message={error} />
      </div>
    </form>
  );
}
