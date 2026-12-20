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
  formatDate,
  formatDocument,
  formatTime,
  formatMinutes,
} from '@/lib/labels';
import { useNow } from '@/lib/live';
import type {
  ConsultationRequest,
  CurfewCategory,
  CurfewRules,
  GuardLot,
  LinkKind,
  LookupAuthorization,
  LookupPerson,
  LotListItem,
  Movement,
  VisitCategory,
} from '@/lib/types';
import { whatsappLink } from '@/lib/whatsapp';
import { CompanionRow, CompanionsField } from './companions-field';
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
  /** Consulta a la UF ya enviada por esta visita, cuando el guardia la retoma. */
  consultation?: ConsultationRequest;
  /** Lo que el guardia eligió en el tablero antes de abrir la ficha. */
  category?: VisitCategory;
  /** Marca, modelo y color del vehículo. */
  vehicle?: string;
}

/** Lo que el guardia ya cargó en la ficha, para no perderlo al pasar a una invitación. */
export interface TypedVisit {
  fullName: string;
  documentNumber: string;
  plate: string;
  vehicle: string;
}

/** Cada cuánto el puesto pregunta si la UF ya respondió. */
const POLL_MS = 2000;

export const VISIT_CATEGORIES: VisitCategory[] = ['visit', 'provider', 'delivery', 'service'];

/**
 * Ficha de ingreso. Quien tiene un vínculo vigente con la UF, o una invitación vigente, entra con un botón. Para el resto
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
  onUseAuthorization,
  curfew,
  deviceReadId = null,
}: {
  communityId: string;
  communityName: string;
  draft: EntryDraft;
  canOverride: boolean;
  onDone: (message: string) => void;
  onCancel: () => void;
  /** Pasa a la ficha de una invitación de la UF, con lo que el guardia ya había cargado. */
  onUseAuthorization: (authorization: LookupAuthorization, typed: TypedVisit) => void;
  /** Hora del toque de queda de cada tipo de visita, según las reglas del barrio. */
  curfew: CurfewRules;
  /** Lectura de un equipo del puesto que se está completando («Asistir»). */
  deviceReadId?: string | null;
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
  const [category, setCategory] = useState<VisitCategory>(draft.consultation?.category ?? draft.category ?? 'visit');
  const [plate, setPlate] = useState(draft.plate);
  const [vehicle, setVehicle] = useState(draft.vehicle ?? '');
  const [arrival, setArrival] = useState<'foot' | 'vehicle'>(draft.plate || draft.vehicle ? 'vehicle' : 'foot');
  /** A pie no se manda patente ni vehículo, aunque el guardia haya escrito algo antes de cambiar. */
  const sentPlate = arrival === 'vehicle' ? plate : '';
  const sentVehicle = arrival === 'vehicle' ? vehicle : '';
  const [companions, setCompanions] = useState(String(authorization?.companions ?? draft.consultation?.companions ?? 0));
  const [notes, setNotes] = useState(draft.consultation?.notes ?? '');
  // Acompañantes sin invitación propia: la guardia les genera una al registrar el ingreso.
  const [companionRows, setCompanionRows] = useState<CompanionRow[]>([]);
  const [companionAuthorizedBy, setCompanionAuthorizedBy] = useState('');
  const [companionResidents, setCompanionResidents] = useState<GuardLot['residents'] | null>(null);
  const [companionInvitations, setCompanionInvitations] = useState<LookupAuthorization[] | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);

  const [allLots, setAllLots] = useState<LotListItem[] | null>(null);
  const [lotSearch, setLotSearch] = useState('');
  const [guardLot, setGuardLot] = useState<GuardLot | null>(null);
  /** Invitaciones de hoy de la UF elegida: si la visita es una de ellas, entra sin consultar. */
  const [lotInvitations, setLotInvitations] = useState<LookupAuthorization[]>([]);
  const [answeredBy, setAnsweredBy] = useState('');
  /** El vecino llamó al puesto para avisar: la guardia carga la invitación a su nombre. */
  const [phoneNotice, setPhoneNotice] = useState(false);
  const [calledBy, setCalledBy] = useState('');
  /** Consulta por el portal de esta visita y cuándo se supo su último estado. */
  const [consultation, setConsultation] = useState<{ request: ConsultationRequest; at: number } | null>(
    draft.consultation ? { request: draft.consultation, at: Date.now() } : null,
  );
  /** El guardia eligió llamar por teléfono aunque la UF use el portal. */
  const [byPhone, setByPhone] = useState(false);
  const [consultNote, setConsultNote] = useState<string | null>(null);
  const now = useNow();

  const [insideWarning, setInsideWarning] = useState<{ since: string; lotCode: string } | null>(null);
  const [confirmInside, setConfirmInside] = useState(false);
  const [rejectedMessage, setRejectedMessage] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const { pending, error, run, setError } = useSubmit();

  // Para elegir la UF de una visita se trae la lista una vez y se filtra acá, sin esperas.
  useEffect(() => {
    if (direct) return;
    api<LotListItem[]>('GET', `${base}/lots`)
      .then(setAllLots)
      .catch(() => setError('No se pudo traer la lista de UF. Probá de nuevo.'));
  }, [base, direct, setError]);

  // Con la UF elegida se muestran sus residentes y teléfonos para hacer la consulta.
  const consultLotId = direct ? null : (lot?.lotId ?? null);
  useEffect(() => {
    setGuardLot(null);
    setAnsweredBy('');
    setLotInvitations([]);
    setPhoneNotice(false);
    setCalledBy('');
    if (consultLotId === null) return;
    let current = true;
    api<GuardLot>('GET', `${base}/guard/lots/${consultLotId}`)
      .then((data) => current && setGuardLot(data))
      .catch(() => current && setError('No se pudieron traer los residentes de la UF. Probá de nuevo.'));
    api<LookupAuthorization[]>('GET', `${base}/guard/expected?lotId=${consultLotId}`)
      .then((data) => current && setLotInvitations(data.filter((a) => a.state === 'valid' && !a.inside)))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [base, consultLotId, setError]);

  // Si vienen más acompañantes de los que dice la invitación, hay que marcar quién de la UF los autorizó.
  const companionsExceed = authorization !== null && companionRows.length > authorization.companions;
  const companionLotId = companionsExceed && companionResidents === null ? authorization.lotId : null;
  useEffect(() => {
    if (companionLotId === null) return;
    api<GuardLot>('GET', `${base}/guard/lots/${companionLotId}`)
      .then((data) => setCompanionResidents(data.residents))
      .catch(() => setError('No se pudieron traer los residentes de la UF. Probá de nuevo.'));
  }, [base, companionLotId, setError]);

  const request = consultation?.request ?? null;
  const track = useCallback((next: ConsultationRequest) => setConsultation({ request: next, at: Date.now() }), []);
  // Mientras la UF no respondió, o aprobó y falta registrar, se pregunta cada 2 segundos cómo sigue.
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
  /** Con la consulta en curso, los datos de la visita son los que se le mostraron a la UF. */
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
  // Mientras carga el aviso del vecino, el guardia termina eso primero: después entra con la invitación.
  const canRegister = !phoneNotice && (direct || approved || showPhones);
  // Con qué tipo va a entrar, para avisar el toque de queda que le toca. Quien manda es la API.
  const enteringAs: string | null = authorization
    ? authorization.category
    : goesToOwnLot
      ? (lot?.kind ?? null)
      : category;
  const curfewTime =
    enteringAs === null || ['owner', 'cohabitant', 'tenant'].includes(enteringAs)
      ? null
      : (person?.curfewTime ?? curfew[enteringAs as CurfewCategory] ?? null);
  /** La consulta terminó sin servir para un ingreso: se explica y se vuelve a elegir cómo consultar. */
  const endedNote =
    !request || locked
      ? null
      : request.state === 'used'
        ? 'Esa aprobación ya se usó para un ingreso.'
        : request.state === 'cancelled'
          ? null
          : 'La consulta venció sin respuesta. Llamá a la UF o volvé a consultar.';
  const namesOf = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`);
  const matchingLots =
    allLots === null
      ? []
      : allLots
          .filter((l) => l.code.toLowerCase().startsWith(lotSearch.trim().toLowerCase()))
          .slice(0, 8);

  /**
   * Antes de asentar una respuesta por teléfono se retira la consulta del portal, así la UF no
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
      setConsultNote('Mientras llamabas, la UF respondió desde el portal. Vale esa respuesta.');
      return false;
    }
  }

  function consult() {
    if (!lot) return setError('Elegí la UF a la que va.');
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
            plate: sentPlate,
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
        setConsultNote('Consulta retirada. Si la visita sigue acá, llamá a la UF.');
      }
    });
  }

  function register(extra: { confirmAlreadyInside?: boolean; override?: { reason: string } } = {}) {
    if (!lot) return setError('Elegí la UF a la que va.');
    void run(async () => {
      const byPortal = approved && !extra.override;
      if (!byPortal && !extra.override && !(await withdraw())) return;
      // Primero las invitaciones de los acompañantes: si la API no las acepta, no entra nadie.
      let generated = companionInvitations;
      if (authorization && companionRows.length > 0 && generated === null) {
        if (companionRows.some((row) => row.fullName.trim() === '' || row.documentNumber.trim() === '')) {
          return setError('Cargá el nombre y el documento de cada acompañante.');
        }
        if (companionsExceed && !companionAuthorizedBy) return setError('Marcá quién de la UF autorizó a los acompañantes.');
        generated = await api<LookupAuthorization[]>('POST', `${base}/guard/companion-invitations`, {
          authorizationId: authorization.authorizationId,
          companions: companionRows.map((row) => ({ fullName: row.fullName, documentNumber: row.documentNumber })),
          ...(companionsExceed ? { calledByPersonId: companionAuthorizedBy } : {}),
        });
        setCompanionInvitations(generated);
      }
      try {
        const movement = await api<Movement>('POST', `${base}/movements/entries`, {
          ...who,
          lotId: lot.lotId,
          plate: sentPlate,
          vehicle: sentVehicle,
          // Los acompañantes con su propia invitación entran por separado: no se cuentan dos veces.
          companions: Math.max(0, (Number(companions) || 0) - (generated?.length ?? 0)),
          notes,
          method: draft.method,
          ...(direct ? {} : { category }),
          ...(authorization ? { authorizationId: authorization.authorizationId } : {}),
          ...(byPortal && request ? { consultationRequestId: request.id } : {}),
          ...(answeredBy && !byPortal && !extra.override ? { approval: { answeredByPersonId: answeredBy } } : {}),
          ...(photo ? { photo } : {}),
          ...(deviceReadId ? { deviceReadId } : {}),
          confirmAlreadyInside: confirmInside || extra.confirmAlreadyInside === true,
          ...(extra.override ? { override: extra.override } : {}),
        });
        const flagged = movement.reviewFlags.map((flag) => REVIEW_FLAG_LABEL[flag] ?? flag);
        // Cada acompañante entra con su invitación. Si alguno falla, queda en Esperados hoy.
        const companionsIn: string[] = [];
        for (const invitation of generated ?? []) {
          try {
            await api<Movement>('POST', `${base}/movements/entries`, {
              visitor: { fullName: invitation.guestName, documentNumber: invitation.guestDocument },
              lotId: invitation.lotId,
              authorizationId: invitation.authorizationId,
              method: 'manual',
              companions: 0,
            });
            companionsIn.push(invitation.guestName);
          } catch {
            // Sigue con los demás; el que falló se registra desde Esperados hoy.
          }
        }
        const missing = (generated?.length ?? 0) - companionsIn.length;
        onDone(
          `Ingreso registrado: ${movement.fullName}, UF ${movement.lotCode}.` +
            (companionsIn.length > 0
              ? ` Con invitación generada en la guardia entraron: ${companionsIn.join(', ')}.`
              : '') +
            (missing > 0 ? ` Falta registrar ${missing} acompañante${missing === 1 ? '' : 's'}: está${missing === 1 ? '' : 'n'} en Esperados hoy.` : '') +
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

  const typed = (): TypedVisit => ({ fullName: name, documentNumber: person?.documentNumber ?? documentNumber, plate: sentPlate, vehicle: sentVehicle });

  function loadPhoneInvitation() {
    if (!lot) return setError('Elegí la UF a la que va.');
    if (name === '') return setError('Escribí el nombre y apellido de quien viene.');
    if (!calledBy) return setError('Marcá quién avisó desde la UF.');
    void run(async () => {
      if (!(await withdraw())) return;
      const created = await api<LookupAuthorization>('POST', `${base}/guard/phone-invitations`, {
        lotId: lot.lotId,
        calledByPersonId: calledBy,
        guestName: name,
        guestDocument: person?.documentNumber ?? documentNumber,
        plate: sentPlate,
        category,
        companions: Number(companions) || 0,
        notes,
      });
      onUseAuthorization(created, typed());
    });
  }

  function reject() {
    if (!lot || !answeredBy) return setError('Marcá quién atendió en la UF.');
    void run(async () => {
      if (!(await withdraw())) return;
      await api('POST', `${base}/rejections`, { ...who, lotId: lot.lotId, answeredByPersonId: answeredBy });
      onDone(`Rechazo registrado: ${name} no ingresa a la UF ${lot.code}.`);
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
            {authorization.invitedBy} para la UF {authorization.lotCode}
          </p>
          <p className="estado-detalle">
            {describeValidity(authorization)}
            {authorization.guestDocument
              ? ` · Documento declarado: ${formatDocument(authorization.guestDocument)}`
              : ' · No declaró documento: pedíselo y cargalo'}
            {authorization.plate ? ` · Patente declarada: ${authorization.plate}` : ''}
            {authorization.vehicle ? ` · ${authorization.vehicle}` : ''}
            {authorization.arrival === 'foot' ? ' · Dijo que llega a pie' : ''}
          </p>
          {(authorization.guestBirthDate || authorization.guestPhone) && (
            <p className="estado-detalle">
              Lo completó el invitado:
              {authorization.guestBirthDate ? ` nació el ${formatDate(authorization.guestBirthDate)}` : ''}
              {authorization.guestBirthDate && authorization.guestPhone ? ' ·' : ''}
              {authorization.guestPhone ? ` teléfono ${authorization.guestPhone}` : ''}
            </p>
          )}
          {authorization.notes && <p className="estado-detalle">Nota del lote: {authorization.notes}</p>}
          {authorization.channel === 'guard_phone' && (
            <p className="estado-detalle">La cargó la guardia porque {authorization.invitedBy} avisó por teléfono.</p>
          )}
          {authorization.companionOf && (
            <p className="estado-detalle">
              La generó la guardia: acompaña a {authorization.companionOf.guestName}.
            </p>
          )}
        </div>
      ) : goesToOwnLot ? (
        <p className="estado verde">
          Autorizado: {KIND_LABEL[(lot?.kind ?? 'owner') as LinkKind].toLowerCase()} de la UF {lot?.code}
        </p>
      ) : approved && request ? (
        <div className="estado verde" role="status">
          <p>
            Aprobado: {request.answeredBy} respondió desde el portal
            {request.answeredAt ? ` a las ${formatTime(request.answeredAt)}` : ''}
          </p>
          <p className="estado-detalle">Registrá el ingreso. La aprobación sirve para un solo ingreso, durante{' '}
            {formatMinutes(request.approvalMinutes)}.
          </p>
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
        <p className="estado dorado">Sin autorización previa: tiene que aprobar la UF.</p>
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
            <legend>UF a la que va</legend>
            {ownLots.map((own) => (
              <label key={own.lotId}>
                <input type="radio" name={`${id}-lote`} checked={lot?.lotId === own.lotId} onChange={() => setLot(own)} />
                UF {own.code}
              </label>
            ))}
          </fieldset>
        )}

        {!direct && (
          <>
            <fieldset className="opciones fichas" disabled={locked}>
              <legend>Qué entra</legend>
              {VISIT_CATEGORIES.map((option) => (
                <label key={option}>
                  <input type="radio" name={`${id}-tipo`} checked={category === option} onChange={() => setCategory(option)} />
                  {CATEGORY_LABEL[option]}
                </label>
              ))}
            </fieldset>

            {lot ? (
              <div className="ficha-lote">
                <strong>UF {lot.code}</strong>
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
                    Cambiar de UF
                  </button>
                )}
              </div>
            ) : (
              <div className="campo">
                <label htmlFor={`${id}-lote-buscar`}>UF a la que va</label>
                <input
                  id={`${id}-lote-buscar`}
                  value={lotSearch}
                  onChange={(e) => setLotSearch(e.target.value)}
                  placeholder="Escribí el número de UF"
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
                        UF {option.code}
                      </button>
                    ))}
                    {allLots !== null && matchingLots.length === 0 && <span className="apagado">No hay una UF con ese número.</span>}
                  </div>
                )}
              </div>
            )}

          </>
        )}

        <fieldset className="opciones fichas" disabled={locked}>
          <legend>Cómo llega</legend>
          <label>
            <input type="radio" name={`${id}-llega`} checked={arrival === 'foot'} onChange={() => setArrival('foot')} />A pie
          </label>
          <label>
            <input type="radio" name={`${id}-llega`} checked={arrival === 'vehicle'} onChange={() => setArrival('vehicle')} />
            En vehículo
          </label>
        </fieldset>

        {arrival === 'vehicle' && (
          <fieldset className="ficha-fila" disabled={locked}>
            <div className="campo angosto">
              <label htmlFor={`${id}-patente`}>Patente</label>
              <input
                id={`${id}-patente`}
                value={plate}
                onChange={(e) => setPlate(e.target.value)}
                maxLength={12}
                autoCapitalize="characters"
                required
              />
            </div>
            <div className="campo">
              <label htmlFor={`${id}-vehiculo`}>Marca, modelo y color</label>
              <input
                id={`${id}-vehiculo`}
                value={vehicle}
                onChange={(e) => setVehicle(e.target.value)}
                maxLength={80}
                placeholder="Ford Ka gris, camioneta blanca de reparto"
              />
            </div>
          </fieldset>
        )}

        <fieldset className="ficha-fila" disabled={locked}>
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

        {authorization && (
          <CompanionsField
            id={id}
            rows={companionRows}
            onChange={setCompanionRows}
            declared={authorization.companions}
            residents={companionResidents}
            authorizedBy={companionAuthorizedBy}
            onAuthorizedBy={setCompanionAuthorizedBy}
            disabled={pending || companionInvitations !== null}
          />
        )}

        {locked && request?.hasPhoto ? (
          <p className="apagado">La foto viajó con la consulta y queda guardada con el ingreso.</p>
        ) : (
          <PhotoField value={photo} onChange={setPhoto} />
        )}

        {!direct && lot && !locked && lotInvitations.length > 0 && (
          <section className="invitaciones-uf" aria-label={`Invitaciones de hoy para la UF ${lot.code}`}>
            <p>
              <strong>
                La UF {lot.code} tiene {lotInvitations.length === 1 ? 'una invitación' : `${lotInvitations.length} invitaciones`} para
                hoy.
              </strong>{' '}
              Si viene a nombre de alguna, entra sin consultar.
            </p>
            <ul>
              {lotInvitations.map((invited) => (
                <li key={invited.authorizationId}>
                  <span>
                    <strong>{invited.guestName}</strong>
                    <span className="apagado">
                      {' '}
                      · {AUTHORIZATION_CATEGORY_LABEL[invited.category]} · invitó {invited.invitedBy}
                      {invited.guestDocument ? ` · DNI ${formatDocument(invited.guestDocument)}` : ''}
                    </span>
                    {invited.channel === 'guard_phone' && <span className="etiqueta dorada">Avisó por teléfono</span>}
                  </span>
                  <button
                    type="button"
                    className="boton chico dorado"
                    aria-label={`Entra con la invitación de ${invited.guestName}`}
                    onClick={() => onUseAuthorization(invited, typed())}
                  >
                    Entra con esta invitación
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {!direct && lot && guardLot && !locked && approvers.length > 0 && (
          <div className="aviso-telefono">
            {phoneNotice ? (
              <fieldset className="consulta">
                <legend>¿Quién de la UF {lot.code} avisó por teléfono?</legend>
                {approvers.map((resident) => (
                  <label key={resident.personId}>
                    <input
                      type="radio"
                      name={`${id}-aviso`}
                      value={resident.personId}
                      checked={calledBy === resident.personId}
                      onChange={() => setCalledBy(resident.personId)}
                    />
                    <span>
                      <strong>{resident.fullName}</strong>
                      <span className="apagado"> · {KIND_LABEL[resident.kind]}</span>
                    </span>
                    <span className="telefono">{resident.phone ?? 'Sin teléfono cargado'}</span>
                  </label>
                ))}
                <p className="apagado">
                  Queda una invitación de hoy, para un solo ingreso, a nombre de quien avisó. Lo ve en su portal.
                </p>
                <div className="acciones">
                  <button type="button" className="boton dorado" disabled={pending || !calledBy} onClick={loadPhoneInvitation}>
                    Cargar la invitación de hoy
                  </button>
                  <button type="button" className="boton chico secundario" onClick={() => setPhoneNotice(false)}>
                    Cancelar
                  </button>
                </div>
              </fieldset>
            ) : (
              <button type="button" className="boton secundario" onClick={() => setPhoneNotice(true)}>
                El vecino avisó por teléfono: cargar invitación
              </button>
            )}
          </div>
        )}

        {!direct && lot && guardLot && !approved && !rejectedByPortal && !phoneNotice && (
          <>
            {waiting && request ? (
              <div className={`espera${timeToCall ? ' vencida' : ''}`}>
                <span className="espera-reloj" role="timer" aria-label="Tiempo para llamar por teléfono">
                  {formatCountdown(untilCall)}
                </span>
                <div className="espera-texto" role="status">
                  <strong>
                    {timeToCall ? `Nadie respondió todavía: llamá a la UF ${lot.code}` : `Esperando la respuesta de la UF ${lot.code}`}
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
                          `Hola ${resident.fullName}, en la entrada de ${communityName} está ${name} para la UF ${lot.code}. ` +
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
                      Consultar a la UF por el portal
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
                <legend>Llamá a la UF y marcá quién atendió</legend>
                {approvers.length === 0 ? (
                  <p className="aviso nota">
                    Esta UF no tiene residentes vigentes cargados, así que nadie puede autorizar la visita. Avisá a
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
              Esta persona figura adentro desde las {formatTime(insideWarning.since)}, en la UF {insideWarning.lotCode},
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

        {canRegister && curfewTime && (
          <p className="aviso nota">
            <strong>Toque de queda: {curfewTime}.</strong> Desde esa hora no puede seguir adentro; si no salió, el
            puesto lo marca en rojo.
          </p>
        )}
        <div className="acciones">
          {canRegister && (
            <button type="submit" className="boton dorado grande" disabled={pending || !lot} autoFocus={direct}>
              Registrar ingreso
            </button>
          )}
          {!direct && lot && showPhones && !phoneNotice && approvers.length > 0 && (
            <button type="button" className="boton peligro" disabled={pending} onClick={reject}>
              La UF rechazó la visita
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
