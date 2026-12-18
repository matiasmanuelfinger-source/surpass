'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { ApiError, api, useSubmit } from '@/lib/client';
import {
  AUTHORIZATION_CATEGORY_LABEL,
  CATEGORY_LABEL,
  KIND_LABEL,
  REVIEW_FLAG_LABEL,
  describeValidity,
  formatCountdown,
  formatDocument,
  formatTime,
} from '@/lib/labels';
import { useNow } from '@/lib/live';
import type {
  ConsultationRequest,
  GuardLot,
  LinkKind,
  LookupAuthorization,
  LookupPerson,
  LotListItem,
  Movement,
  VisitCategory,
} from '@/lib/types';
import { whatsappLink } from '@/lib/whatsapp';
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
  /** Consulta al lote ya enviada por esta visita, cuando el guardia la retoma. */
  consultation?: ConsultationRequest;
}

/** Cada cuánto el puesto pregunta si el lote ya respondió. */
const POLL_MS = 2000;

const VISIT_CATEGORIES: VisitCategory[] = ['visit', 'delivery', 'service'];

/**
 * Ficha de ingreso. Quien tiene un vínculo vigente con el lote, o una invitación vigente, entra con un botón. Para el resto
 * el guardia consulta al lote: por el portal si algún residente lo usa, y por teléfono si nadie
 * responde a tiempo o no hay portal. La API es la que decide si el ingreso corresponde.
 */
export function EntryForm({
  communityId,
  communityName,
  draft,
  canOverride,
  onDone,
  onCancel,
}: {
  communityId: string;
  communityName: string;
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
  const [category, setCategory] = useState<VisitCategory>(draft.consultation?.category ?? 'visit');
  const [plate, setPlate] = useState(draft.plate);
  const [companions, setCompanions] = useState(String(authorization?.companions ?? draft.consultation?.companions ?? 0));
  const [notes, setNotes] = useState(draft.consultation?.notes ?? '');
  const [photo, setPhoto] = useState<string | null>(null);

  const [allLots, setAllLots] = useState<LotListItem[] | null>(null);
  const [lotSearch, setLotSearch] = useState('');
  const [guardLot, setGuardLot] = useState<GuardLot | null>(null);
  const [answeredBy, setAnsweredBy] = useState('');
  /** Consulta por el portal de esta visita y cuándo se supo su último estado. */
  const [consultation, setConsultation] = useState<{ request: ConsultationRequest; at: number } | null>(
    draft.consultation ? { request: draft.consultation, at: Date.now() } : null,
  );
  /** El guardia eligió llamar por teléfono aunque el lote use el portal. */
  const [byPhone, setByPhone] = useState(false);
  const [consultNote, setConsultNote] = useState<string | null>(null);
  const now = useNow();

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

  const request = consultation?.request ?? null;
  const track = useCallback((next: ConsultationRequest) => setConsultation({ request: next, at: Date.now() }), []);
  // Mientras el lote no respondió, o aprobó y falta registrar, se pregunta cada 2 segundos cómo sigue.
  const followId = request && (request.state === 'waiting' || request.state === 'approved') ? request.id : null;
  useEffect(() => {
    if (followId === null) return;
    let current = true;
    const check = () => {
      if (document.hidden) return;
      api<ConsultationRequest>('GET', `${base}/consultation-requests/${followId}`)
        .then((next) => current && track(next))
        .catch(() => undefined);
    };
    const timer = window.setInterval(check, POLL_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [base, followId, track]);

  const elapsed = consultation ? (now - consultation.at) / 1000 : 0;
  const waiting = request?.state === 'waiting' && request.secondsUntilExpiry - elapsed > 0;
  const approved = request?.state === 'approved';
  const rejectedByPortal = request?.state === 'rejected';
  /** Segundos que faltan para llamar por teléfono. En cero, aparecen los teléfonos. */
  const untilCall = waiting && request ? request.secondsUntilCall - elapsed : 0;
  const timeToCall = waiting && untilCall <= 0;
  /** Con la consulta en curso, los datos de la visita son los que se le mostraron al lote. */
  const locked = waiting || approved || rejectedByPortal;

  const who = person ? { personId: person.personId } : { visitor: { fullName, documentNumber } };
  const name = person ? person.fullName : fullName.trim();
  const approvers = guardLot?.residents.filter((r) => r.canApprove) ?? [];
  const recipients = guardLot?.portalRecipients ?? [];
  /** Residentes que reciben la consulta en el portal: a ellos se les puede avisar por WhatsApp. */
  const notifiable = guardLot?.residents.filter((r) => r.canApprove && recipients.includes(r.fullName)) ?? [];
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const hasPortal = recipients.length > 0;
  /** Se muestran los teléfonos: no hay portal, el guardia lo pidió, o pasó el tiempo de espera. */
  const showPhones = !approved && !rejectedByPortal && (waiting ? timeToCall : !hasPortal || byPhone);
  const canRegister = direct || approved || showPhones;
  /** La consulta terminó sin servir para un ingreso: se explica y se vuelve a elegir cómo consultar. */
  const endedNote =
    !request || locked
      ? null
      : request.state === 'used'
        ? 'Esa aprobación ya se usó para un ingreso.'
        : request.state === 'cancelled'
          ? null
          : 'La consulta venció sin respuesta. Llamá al lote o volvé a consultar.';
  const namesOf = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`);
  const matchingLots =
    allLots === null
      ? []
      : allLots
          .filter((l) => l.code.toLowerCase().startsWith(lotSearch.trim().toLowerCase()))
          .slice(0, 8);

  /**
   * Antes de asentar una respuesta por teléfono se retira la consulta del portal, así el lote no
   * responde dos veces. Si justo respondió por el portal, vale esa respuesta: devuelve false.
   */
  async function withdraw(): Promise<boolean> {
    if (!request || request.state !== 'waiting') return true;
    try {
      track(await api<ConsultationRequest>('POST', `${base}/consultation-requests/${request.id}/cancel`));
      return true;
    } catch (err) {
      const detail = err instanceof ApiError ? (err.detail as { code?: string } | null) : null;
      if (detail?.code !== 'already_answered') throw err;
      track(await api<ConsultationRequest>('GET', `${base}/consultation-requests/${request.id}`));
      setAnsweredBy('');
      setConsultNote('Mientras llamabas, el lote respondió desde el portal. Vale esa respuesta.');
      return false;
    }
  }

  function consult() {
    if (!lot) return setError('Elegí el lote al que va.');
    if (!person && fullName.trim() === '') return setError('Escribí el nombre y apellido de la visita antes de consultar.');
    setConsultNote(null);
    setRejectedMessage(null);
    void run(async () => {
      try {
        track(
          await api<ConsultationRequest>('POST', `${base}/consultation-requests`, {
            ...who,
            lotId: lot.lotId,
            category,
            plate,
            companions: Number(companions) || 0,
            notes,
            ...(photo ? { photo } : {}),
          }),
        );
        setByPhone(false);
        setAnsweredBy('');
      } catch (err) {
        const detail = err instanceof ApiError ? (err.detail as { code?: string; requestId?: string } | null) : null;
        if (detail?.code === 'rejected') return setRejectedMessage((err as ApiError).message);
        if (detail?.code === 'no_shift') return window.location.reload();
        // Otro puesto ya consultó por esta misma visita: se sigue esa consulta.
        if (detail?.code === 'already_waiting' && detail.requestId) {
          return track(await api<ConsultationRequest>('GET', `${base}/consultation-requests/${detail.requestId}`));
        }
        if (detail?.code === 'no_portal') setByPhone(true);
        throw err;
      }
    });
  }

  function withdrawConsultation() {
    setConsultNote(null);
    void run(async () => {
      if (await withdraw()) {
        setByPhone(true);
        setConsultNote('Consulta retirada. Si la visita sigue acá, llamá al lote.');
      }
    });
  }

  function register(extra: { confirmAlreadyInside?: boolean; override?: { reason: string } } = {}) {
    if (!lot) return setError('Elegí el lote al que va.');
    void run(async () => {
      const byPortal = approved && !extra.override;
      if (!byPortal && !extra.override && !(await withdraw())) return;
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
          ...(byPortal && request ? { consultationRequestId: request.id } : {}),
          ...(answeredBy && !byPortal && !extra.override ? { approval: { answeredByPersonId: answeredBy } } : {}),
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
        // La aprobación dejó de servir (venció o ya se usó en otro puesto): se muestra cómo quedó.
        if (request && (detail?.code === 'request_expired' || detail?.code === 'request_used')) {
          track(await api<ConsultationRequest>('GET', `${base}/consultation-requests/${request.id}`));
        }
        throw err;
      }
    });
  }

  function reject() {
    if (!lot || !answeredBy) return setError('Marcá quién atendió en el lote.');
    void run(async () => {
      if (!(await withdraw())) return;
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
      ) : approved && request ? (
        <div className="estado verde" role="status">
          <p>
            Aprobado: {request.answeredBy} respondió desde el portal
            {request.answeredAt ? ` a las ${formatTime(request.answeredAt)}` : ''}
          </p>
          <p className="estado-detalle">Registrá el ingreso. La aprobación sirve para un solo ingreso, durante 30 minutos.</p>
        </div>
      ) : rejectedByPortal && request ? (
        <div className="estado rojo" role="alert">
          <p>Rechazado: {request.answeredBy} respondió desde el portal que no entra</p>
          <p className="estado-detalle">
            {canOverride
              ? 'Como supervisor podés autorizar el ingreso igual, con el motivo por escrito.'
              : 'Solo un supervisor puede autorizar el ingreso, con motivo escrito.'}
          </p>
        </div>
      ) : (
        <p className="estado dorado">Sin autorización previa: tiene que aprobar el lote.</p>
      )}

      <form
        className="ficha-campos"
        onSubmit={(event) => {
          event.preventDefault();
          if (canRegister) register();
          else if (!locked && lot && hasPortal) consult();
        }}
      >
        {!person && (
          <fieldset className="ficha-fila" disabled={locked}>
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
          </fieldset>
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
            <fieldset className="opciones" disabled={locked}>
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
                {!locked && (
                  <button
                    type="button"
                    className="boton chico secundario"
                    onClick={() => {
                      setLot(null);
                      setRejectedMessage(null);
                      setConsultation(null);
                      setByPhone(false);
                      setConsultNote(null);
                    }}
                  >
                    Cambiar de lote
                  </button>
                )}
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

          </>
        )}

        <fieldset className="ficha-fila" disabled={locked}>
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
        </fieldset>

        {locked && request?.hasPhoto ? (
          <p className="apagado">La foto viajó con la consulta y queda guardada con el ingreso.</p>
        ) : (
          <PhotoField value={photo} onChange={setPhoto} />
        )}

        {!direct && lot && guardLot && !approved && !rejectedByPortal && (
          <>
            {waiting && request ? (
              <div className={`espera${timeToCall ? ' vencida' : ''}`}>
                <span className="espera-reloj" role="timer" aria-label="Tiempo para llamar por teléfono">
                  {formatCountdown(untilCall)}
                </span>
                <div className="espera-texto" role="status">
                  <strong>
                    {timeToCall ? `Nadie respondió todavía: llamá al lote ${lot.code}` : `Esperando la respuesta del lote ${lot.code}`}
                  </strong>
                  <span>
                    {request.recipients.length > 0 ? `Se le avisó a ${namesOf(request.recipients)}. ` : ''}
                    {timeToCall
                      ? 'Si responden desde el portal mientras llamás, lo vas a ver acá.'
                      : 'Cuando la cuenta llegue a cero, llamá por teléfono.'}
                  </span>
                </div>
                <button type="button" className="boton chico secundario" disabled={pending} onClick={withdrawConsultation}>
                  Retirar la consulta
                </button>
                {notifiable.length > 0 && (
                  <div className="avisar-whatsapp">
                    <span className="apagado">Si no lo ven, avisales desde el WhatsApp del puesto:</span>
                    {notifiable.map((resident) => (
                      <a
                        key={resident.personId}
                        className="boton chico secundario"
                        href={whatsappLink(
                          resident.phone,
                          `Hola ${resident.fullName}, en la entrada de ${communityName} está ${name} para el lote ${lot.code}. ` +
                            `Entrá a SurPass para aprobar o rechazar el ingreso: ${origin}/b/${communityId}`,
                        )}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Avisarle a {resident.fullName} por WhatsApp
                      </a>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              hasPortal &&
              !byPhone && (
                <div className="consultar">
                  <p>
                    <strong>
                      {namesOf(recipients)} {recipients.length === 1 ? 'responde' : 'responden'} desde el portal.
                    </strong>{' '}
                    Al consultar les llega el nombre, el tipo de ingreso, la patente, las observaciones y la foto que cargaste acá.
                  </p>
                  {endedNote && (
                    <p className="aviso nota" role="status">
                      {endedNote}
                    </p>
                  )}
                  <div className="acciones">
                    <button type="button" className="boton dorado grande" disabled={pending} onClick={consult}>
                      Consultar al lote por el portal
                    </button>
                    <button type="button" className="boton secundario" disabled={pending} onClick={() => setByPhone(true)}>
                      Llamar por teléfono
                    </button>
                  </div>
                </div>
              )
            )}
            {consultNote && (
              <p className="aviso nota" role="status">
                {consultNote}
              </p>
            )}
            {showPhones && (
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
            {showPhones && hasPortal && !waiting && (
              <div>
                <button type="button" className="boton chico secundario" disabled={pending} onClick={() => setByPhone(false)}>
                  Mejor consultar por el portal
                </button>
              </div>
            )}
          </>
        )}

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
        {(rejectedMessage || rejectedByPortal) && canOverride && (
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
          {canRegister && (
            <button type="submit" className="boton dorado grande" disabled={pending || !lot} autoFocus={direct}>
              Registrar ingreso
            </button>
          )}
          {!direct && lot && showPhones && approvers.length > 0 && (
            <button type="button" className="boton peligro" disabled={pending} onClick={reject}>
              El lote rechazó la visita
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
