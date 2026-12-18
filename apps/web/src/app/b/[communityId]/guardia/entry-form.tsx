'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { ApiError, api, useSubmit } from '@/lib/client';
import { AUTHORIZATION_CATEGORY_LABEL, CATEGORY_LABEL, KIND_LABEL, REVIEW_FLAG_LABEL, describeValidity, formatDocument, formatTime } from '@/lib/labels';
import type { GuardLot, LinkKind, LookupAuthorization, LookupPerson, LotListItem, Movement, VisitCategory } from '@/lib/types';
import { PhotoField } from './photo-field';

export interface EntryDraft {
  /** Persona del padrón, si la búsqueda la encontró. */
  person: LookupPerson | null;
  fullName: string;
  documentNumber: string;
  lot: { lotId: string; code: string } | null;
  plate: string;
  method: 'manual' | 'dni_scan' | 'qr';
  /** Invitación o autorización permanente con la que entra, si la búsqueda o el QR la encontraron. */
  authorization: LookupAuthorization | null;
}

const VISIT_CATEGORIES: VisitCategory[] = ['visit', 'delivery', 'service'];

/**
 * Ficha de ingreso. Quien tiene un vínculo vigente con el lote, o una invitación vigente, entra con un botón. Para el resto
 * el guardia llama al lote y deja asentado quién atendió y qué dijo; la API es la que decide si
 * el ingreso corresponde.
 */
export function EntryForm({
  communityId,
  draft,
  canOverride,
  onDone,
  onCancel,
}: {
  communityId: string;
  draft: EntryDraft;
  canOverride: boolean;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const base = `/communities/${communityId}`;
  const person = draft.person;
  const ownLots = useMemo(() => {
    const seen = new Map<string, { lotId: string; code: string; kind: string }>();
    for (const link of person?.links ?? []) {
      if (link.current && !seen.has(link.lotId)) seen.set(link.lotId, { lotId: link.lotId, code: link.lotCode, kind: link.kind });
    }
    return [...seen.values()];
  }, [person]);
  const authorization = draft.authorization;
  const goesToOwnLot =
    !authorization && ownLots.length > 0 && (draft.lot === null || ownLots.some((l) => l.lotId === draft.lot?.lotId));
  /** Entra sin consultar al lote: por el padrón o por una autorización. */
  const direct = goesToOwnLot || authorization !== null;

  const [lot, setLot] = useState<{ lotId: string; code: string; kind?: string } | null>(
    goesToOwnLot ? (ownLots.find((l) => l.lotId === draft.lot?.lotId) ?? ownLots[0]) : draft.lot,
  );
  const [fullName, setFullName] = useState(draft.fullName);
  const [documentNumber, setDocumentNumber] = useState(draft.documentNumber);
  const [category, setCategory] = useState<VisitCategory>('visit');
  const [plate, setPlate] = useState(draft.plate);
  const [companions, setCompanions] = useState(String(authorization?.companions ?? 0));
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);

  const [allLots, setAllLots] = useState<LotListItem[] | null>(null);
  const [lotSearch, setLotSearch] = useState('');
  const [guardLot, setGuardLot] = useState<GuardLot | null>(null);
  const [answeredBy, setAnsweredBy] = useState('');

  const [insideWarning, setInsideWarning] = useState<{ since: string; lotCode: string } | null>(null);
  const [confirmInside, setConfirmInside] = useState(false);
  const [rejectedMessage, setRejectedMessage] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const { pending, error, run, setError } = useSubmit();

  // Para elegir el lote de una visita se trae la lista una vez y se filtra acá, sin esperas.
  useEffect(() => {
    if (direct) return;
    api<LotListItem[]>('GET', `${base}/lots`)
      .then(setAllLots)
      .catch(() => setError('No se pudo traer la lista de lotes. Probá de nuevo.'));
  }, [base, direct, setError]);

  // Con el lote elegido se muestran sus residentes y teléfonos para hacer la consulta.
  const consultLotId = direct ? null : (lot?.lotId ?? null);
  useEffect(() => {
    setGuardLot(null);
    setAnsweredBy('');
    if (consultLotId === null) return;
    let current = true;
    api<GuardLot>('GET', `${base}/guard/lots/${consultLotId}`)
      .then((data) => current && setGuardLot(data))
      .catch(() => current && setError('No se pudieron traer los residentes del lote. Probá de nuevo.'));
    return () => {
      current = false;
    };
  }, [base, consultLotId, setError]);

  const who = person ? { personId: person.personId } : { visitor: { fullName, documentNumber } };
  const name = person ? person.fullName : fullName.trim();
  const approvers = guardLot?.residents.filter((r) => r.canApprove) ?? [];
  const matchingLots =
    allLots === null
      ? []
      : allLots
          .filter((l) => l.code.toLowerCase().startsWith(lotSearch.trim().toLowerCase()))
          .slice(0, 8);

  function register(extra: { confirmAlreadyInside?: boolean; override?: { reason: string } } = {}) {
    if (!lot) return setError('Elegí el lote al que va.');
    void run(async () => {
      try {
        const movement = await api<Movement>('POST', `${base}/movements/entries`, {
          ...who,
          lotId: lot.lotId,
          plate,
          companions: Number(companions) || 0,
          notes,
          method: draft.method,
          ...(direct ? {} : { category }),
          ...(authorization ? { authorizationId: authorization.authorizationId } : {}),
          ...(answeredBy && !extra.override ? { approval: { answeredByPersonId: answeredBy } } : {}),
          ...(photo ? { photo } : {}),
          confirmAlreadyInside: confirmInside || extra.confirmAlreadyInside === true,
          ...(extra.override ? { override: extra.override } : {}),
        });
        const flagged = movement.reviewFlags.map((flag) => REVIEW_FLAG_LABEL[flag] ?? flag);
        onDone(
          `Ingreso registrado: ${movement.fullName}, lote ${movement.lotCode}.` +
            (flagged.length > 0 ? ` Quedó marcado para el supervisor: ${flagged.join(' y ')}.` : ''),
        );
      } catch (err) {
        const detail = err instanceof ApiError ? (err.detail as { code?: string; inside?: { since: string; lotCode: string } }) : null;
        if (detail?.code === 'already_inside' && detail.inside) return setInsideWarning(detail.inside);
        if (detail?.code === 'rejected') return setRejectedMessage((err as ApiError).message);
        if (detail?.code === 'no_shift') return window.location.reload();
        throw err;
      }
    });
  }

  function reject() {
    if (!lot || !answeredBy) return setError('Marcá quién atendió en el lote.');
    void run(async () => {
      await api('POST', `${base}/rejections`, { ...who, lotId: lot.lotId, answeredByPersonId: answeredBy });
      onDone(`Rechazo registrado: ${name} no ingresa al lote ${lot.code}.`);
    });
  }

  return (
    <section className="ficha" aria-labelledby={`${id}-titulo`}>
      <div className="ficha-cabeza">
        <div>
          <h2 id={`${id}-titulo`}>
            {authorization ? `Ingreso de ${authorization.guestName}` : goesToOwnLot || person ? `Ingreso de ${person?.fullName}` : 'Visita sin aviso'}
          </h2>
          {person?.documentNumber && <span className="apagado">DNI {formatDocument(person.documentNumber)}</span>}
        </div>
        <button type="button" className="boton chico secundario" onClick={onCancel}>
          Volver a la búsqueda
        </button>
      </div>

      {authorization ? (
        <div className="estado verde">
          <p>
            Autorizado: {AUTHORIZATION_CATEGORY_LABEL[authorization.category].toLowerCase()} con invitación de{' '}
            {authorization.invitedBy} para el lote {authorization.lotCode}
          </p>
          <p className="estado-detalle">
            {describeValidity(authorization)}
            {authorization.guestDocument
              ? ` · Documento declarado: ${formatDocument(authorization.guestDocument)}`
              : ' · No declaró documento: pedíselo y cargalo'}
            {authorization.plate ? ` · Patente declarada: ${authorization.plate}` : ''}
          </p>
          {authorization.notes && <p className="estado-detalle">Nota del lote: {authorization.notes}</p>}
        </div>
      ) : goesToOwnLot ? (
        <p className="estado verde">
          Autorizado: {KIND_LABEL[(lot?.kind ?? 'owner') as LinkKind].toLowerCase()} del lote {lot?.code}
        </p>
      ) : (
        <p className="estado dorado">Sin autorización previa: tiene que aprobar el lote.</p>
      )}

      <form
        className="ficha-campos"
        onSubmit={(event) => {
          event.preventDefault();
          register();
        }}
      >
        {!person && (
          <div className="ficha-fila">
            <div className="campo">
              <label htmlFor={`${id}-nombre`}>Nombre y apellido</label>
              <input id={`${id}-nombre`} value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={120} />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-documento`}>Documento</label>
              <input
                id={`${id}-documento`}
                value={documentNumber}
                onChange={(e) => setDocumentNumber(e.target.value)}
                inputMode="numeric"
                maxLength={20}
              />
            </div>
          </div>
        )}

        {goesToOwnLot && ownLots.length > 1 && (
          <fieldset className="opciones">
            <legend>Lote al que va</legend>
            {ownLots.map((own) => (
              <label key={own.lotId}>
                <input type="radio" name={`${id}-lote`} checked={lot?.lotId === own.lotId} onChange={() => setLot(own)} />
                Lote {own.code}
              </label>
            ))}
          </fieldset>
        )}

        {!direct && (
          <>
            <fieldset className="opciones">
              <legend>Tipo de ingreso</legend>
              {VISIT_CATEGORIES.map((option) => (
                <label key={option}>
                  <input type="radio" name={`${id}-tipo`} checked={category === option} onChange={() => setCategory(option)} />
                  {CATEGORY_LABEL[option]}
                </label>
              ))}
            </fieldset>

            {lot ? (
              <div className="ficha-lote">
                <strong>Lote {lot.code}</strong>
                <button
                  type="button"
                  className="boton chico secundario"
                  onClick={() => {
                    setLot(null);
                    setRejectedMessage(null);
                  }}
                >
                  Cambiar de lote
                </button>
              </div>
            ) : (
              <div className="campo">
                <label htmlFor={`${id}-lote-buscar`}>Lote al que va</label>
                <input
                  id={`${id}-lote-buscar`}
                  value={lotSearch}
                  onChange={(e) => setLotSearch(e.target.value)}
                  placeholder="Escribí el número de lote"
                  autoComplete="off"
                />
                {lotSearch.trim() !== '' && (
                  <div className="acciones" style={{ gap: '0.375rem' }}>
                    {matchingLots.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className="boton chico secundario"
                        onClick={() => setLot({ lotId: option.id, code: option.code })}
                      >
                        Lote {option.code}
                      </button>
                    ))}
                    {allLots !== null && matchingLots.length === 0 && <span className="apagado">No hay un lote con ese número.</span>}
                  </div>
                )}
              </div>
            )}

            {lot && guardLot && (
              <fieldset className="consulta">
                <legend>Llamá al lote y marcá quién atendió</legend>
                {approvers.length === 0 ? (
                  <p className="aviso nota">
                    Este lote no tiene residentes vigentes cargados, así que nadie puede autorizar la visita. Avisá a
                    la administración.
                  </p>
                ) : (
                  approvers.map((resident) => (
                    <label key={resident.personId}>
                      <input
                        type="radio"
                        name={`${id}-atendio`}
                        value={resident.personId}
                        checked={answeredBy === resident.personId}
                        onChange={() => setAnsweredBy(resident.personId)}
                        required={!canOverride}
                      />
                      <span>
                        <strong>{resident.fullName}</strong>
                        <span className="apagado"> · {KIND_LABEL[resident.kind]}</span>
                      </span>
                      <span className="telefono">{resident.phone ?? 'Sin teléfono cargado'}</span>
                    </label>
                  ))
                )}
              </fieldset>
            )}
          </>
        )}

        <div className="ficha-fila">
          <div className="campo angosto">
            <label htmlFor={`${id}-patente`}>Patente</label>
            <input id={`${id}-patente`} value={plate} onChange={(e) => setPlate(e.target.value)} maxLength={12} autoCapitalize="characters" />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-acompanantes`}>Acompañantes</label>
            <input
              id={`${id}-acompanantes`}
              type="number"
              min={0}
              max={50}
              value={companions}
              onChange={(e) => setCompanions(e.target.value)}
            />
          </div>
          <div className="campo">
            <label htmlFor={`${id}-notas`}>Observaciones</label>
            <input id={`${id}-notas`} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />
          </div>
        </div>

        <PhotoField value={photo} onChange={setPhoto} />

        <ErrorNote message={error} />

        {insideWarning && (
          <div className="aviso nota" role="alert">
            <p>
              Esta persona figura adentro desde las {formatTime(insideWarning.since)}, en el lote {insideWarning.lotCode},
              y no registró la salida.
            </p>
            <button
              type="button"
              className="boton chico"
              disabled={pending}
              onClick={() => {
                setInsideWarning(null);
                setConfirmInside(true);
                register({ confirmAlreadyInside: true });
              }}
            >
              Registrar el ingreso igual
            </button>
          </div>
        )}

        {rejectedMessage && (
          <div className="aviso error" role="alert">
            <p>{rejectedMessage}</p>
          </div>
        )}
        {rejectedMessage && canOverride && (
          <div className="campo">
            <label htmlFor={`${id}-motivo`}>Motivo para autorizar el ingreso a pesar del rechazo</label>
            <textarea id={`${id}-motivo`} rows={2} value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} maxLength={300} />
            <div>
              <button
                type="button"
                className="boton"
                disabled={pending || overrideReason.trim().length < 5}
                onClick={() => register({ override: { reason: overrideReason } })}
              >
                Autorizar el ingreso con este motivo
              </button>
            </div>
          </div>
        )}

        <div className="acciones">
          <button type="submit" className="boton dorado grande" disabled={pending || !lot} autoFocus={direct}>
            Registrar ingreso
          </button>
          {!direct && lot && approvers.length > 0 && (
            <button type="button" className="boton peligro" disabled={pending} onClick={reject}>
              El lote rechazó la visita
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
