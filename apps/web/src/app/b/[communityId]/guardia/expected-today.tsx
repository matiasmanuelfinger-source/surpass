'use client';

import { useEffect, useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  AUTHORIZATION_CATEGORY_LABEL,
  AUTHORIZATION_STATE_LABEL,
  CATEGORY_LABEL,
  KIND_LABEL,
  describeValidity,
} from '@/lib/labels';
import type { GuardLot, LookupAuthorization, LotListItem, VisitCategory } from '@/lib/types';
import { VISIT_CATEGORIES } from './entry-form';

/**
 * Esperados hoy: las invitaciones que sirven en el día, de todo el barrio. Desde acá se abre la
 * ficha de ingreso de quien llega, y se carga el aviso de un vecino que llama para decir que viene
 * alguien (una invitación de hoy a su nombre).
 */
export function ExpectedToday({
  communityId,
  expected,
  onEntry,
  onLoaded,
}: {
  communityId: string;
  expected: LookupAuthorization[];
  onEntry: (authorization: LookupAuthorization) => void;
  onLoaded: (message: string) => void;
}) {
  const id = useId();
  const [loading, setLoading] = useState(false);
  const pending = expected.filter((a) => !a.inside);
  const insideCount = expected.length - pending.length;

  return (
    <section aria-labelledby={`${id}-titulo`}>
      <h2 id={`${id}-titulo`}>
        Esperados hoy <span className="cuenta">{pending.length}</span>
      </h2>
      {loading ? (
        <PhoneInvitationForm
          communityId={communityId}
          onCancel={() => setLoading(false)}
          onDone={(created) => {
            setLoading(false);
            onLoaded(
              `Invitación cargada: ${created.guestName} para la UF ${created.lotCode}, avisó ${created.invitedBy}.`,
            );
          }}
        />
      ) : (
        <div className="acciones">
          <button type="button" className="boton chico secundario" onClick={() => setLoading(true)}>
            Cargar el aviso de un vecino
          </button>
        </div>
      )}
      {pending.length === 0 ? (
        <p className="apagado">No queda nadie por llegar con invitación hoy.</p>
      ) : (
        <ul className="adentro esperados">
          {pending.map((a) => (
            <li key={a.authorizationId}>
              <div>
                <strong>{a.guestName}</strong>
                <span className="apagado">
                  {AUTHORIZATION_CATEGORY_LABEL[a.category]} · UF {a.lotCode} · invitó {a.invitedBy}
                </span>
                <span className="apagado">{describeValidity(a)}</span>
                {a.channel === 'guard_phone' && <span className="etiqueta dorada">Avisó por teléfono</span>}
                {a.state !== 'valid' && <span className="etiqueta roja">{AUTHORIZATION_STATE_LABEL[a.state]}</span>}
                {a.plate && <span className="patente">{a.plate}</span>}
              </div>
              {a.state === 'valid' && (
                <button
                  type="button"
                  className="boton chico dorado"
                  aria-label={`Registrar ingreso de ${a.guestName}`}
                  onClick={() => onEntry(a)}
                >
                  Registrar ingreso
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {insideCount > 0 && pending.length > 0 && (
        <p className="apagado">
          {insideCount === 1 ? 'Uno ya entró' : `${insideCount} ya entraron`} y figura{insideCount === 1 ? '' : 'n'} en
          Adentro ahora.
        </p>
      )}
    </section>
  );
}

/** El vecino llama antes de que llegue la visita: queda una invitación de hoy a su nombre. */
function PhoneInvitationForm({
  communityId,
  onCancel,
  onDone,
}: {
  communityId: string;
  onCancel: () => void;
  onDone: (created: LookupAuthorization) => void;
}) {
  const id = useId();
  const base = `/communities/${communityId}`;
  const [lots, setLots] = useState<LotListItem[] | null>(null);
  const [lotSearch, setLotSearch] = useState('');
  const [lot, setLot] = useState<{ lotId: string; code: string } | null>(null);
  const [guardLot, setGuardLot] = useState<GuardLot | null>(null);
  const [calledBy, setCalledBy] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestDocument, setGuestDocument] = useState('');
  const [category, setCategory] = useState<VisitCategory>('visit');
  const [byVehicle, setByVehicle] = useState(false);
  const [plate, setPlate] = useState('');
  const [notes, setNotes] = useState('');
  const { pending, error, run, setError } = useSubmit();

  useEffect(() => {
    api<LotListItem[]>('GET', `${base}/lots`)
      .then(setLots)
      .catch(() => setError('No se pudo traer la lista de UF. Probá de nuevo.'));
  }, [base, setError]);

  useEffect(() => {
    setGuardLot(null);
    setCalledBy('');
    if (!lot) return;
    let current = true;
    api<GuardLot>('GET', `${base}/guard/lots/${lot.lotId}`)
      .then((data) => current && setGuardLot(data))
      .catch(() => current && setError('No se pudieron traer los residentes de la UF. Probá de nuevo.'));
    return () => {
      current = false;
    };
  }, [base, lot, setError]);

  const matching =
    lots === null || lotSearch.trim() === ''
      ? []
      : lots.filter((l) => l.code.toLowerCase().startsWith(lotSearch.trim().toLowerCase())).slice(0, 8);
  const approvers = guardLot?.residents.filter((r) => r.canApprove) ?? [];

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lot) return setError('Elegí la UF del vecino que avisó.');
    if (!calledBy) return setError('Marcá quién avisó desde la UF.');
    void run(async () => {
      onDone(
        await api<LookupAuthorization>('POST', `${base}/guard/phone-invitations`, {
          lotId: lot.lotId,
          calledByPersonId: calledBy,
          guestName,
          guestDocument,
          plate: byVehicle ? plate : '',
          category,
          notes,
        }),
      );
    });
  }

  return (
    <form className="cierre aviso-vecino" aria-label="Aviso de un vecino por teléfono" onSubmit={submit}>
      {lot ? (
        <div className="ficha-lote">
          <strong>UF {lot.code}</strong>
          <button type="button" className="boton chico secundario" onClick={() => setLot(null)}>
            Cambiar de UF
          </button>
        </div>
      ) : (
        <div className="campo">
          <label htmlFor={`${id}-uf`}>UF del vecino que avisó</label>
          <input
            id={`${id}-uf`}
            value={lotSearch}
            onChange={(e) => setLotSearch(e.target.value)}
            placeholder="Escribí el número de UF"
            autoComplete="off"
          />
          {lotSearch.trim() !== '' && (
            <div className="acciones" style={{ gap: '0.375rem' }}>
              {matching.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className="boton chico secundario"
                  onClick={() => setLot({ lotId: option.id, code: option.code })}
                >
                  UF {option.code}
                </button>
              ))}
              {lots !== null && matching.length === 0 && <span className="apagado">No hay una UF con ese número.</span>}
            </div>
          )}
        </div>
      )}

      {lot && guardLot && (
        <fieldset className="consulta">
          <legend>¿Quién avisó?</legend>
          {approvers.length === 0 ? (
            <p className="aviso nota">Esta UF no tiene residentes vigentes: nadie puede autorizar visitas.</p>
          ) : (
            approvers.map((resident) => (
              <label key={resident.personId}>
                <input
                  type="radio"
                  name={`${id}-aviso`}
                  checked={calledBy === resident.personId}
                  onChange={() => setCalledBy(resident.personId)}
                />
                <span>
                  <strong>{resident.fullName}</strong>
                  <span className="apagado"> · {KIND_LABEL[resident.kind]}</span>
                </span>
              </label>
            ))
          )}
        </fieldset>
      )}

      <div className="campo">
        <label htmlFor={`${id}-nombre`}>Quién viene</label>
        <input
          id={`${id}-nombre`}
          value={guestName}
          onChange={(e) => setGuestName(e.target.value)}
          required
          maxLength={120}
        />
      </div>
      <div className="campo angosto">
        <label htmlFor={`${id}-documento`}>Documento, si lo dijo</label>
        <input
          id={`${id}-documento`}
          value={guestDocument}
          onChange={(e) => setGuestDocument(e.target.value)}
          inputMode="numeric"
          maxLength={20}
        />
      </div>
      <fieldset className="opciones fichas">
        <legend>Qué entra</legend>
        {VISIT_CATEGORIES.map((option) => (
          <label key={option}>
            <input
              type="radio"
              name={`${id}-tipo`}
              checked={category === option}
              onChange={() => setCategory(option)}
            />
            {CATEGORY_LABEL[option]}
          </label>
        ))}
      </fieldset>
      <fieldset className="opciones fichas">
        <legend>Cómo llega</legend>
        <label>
          <input type="radio" name={`${id}-llega`} checked={!byVehicle} onChange={() => setByVehicle(false)} />A pie
        </label>
        <label>
          <input type="radio" name={`${id}-llega`} checked={byVehicle} onChange={() => setByVehicle(true)} />
          En vehículo
        </label>
      </fieldset>
      {byVehicle && (
        <div className="campo angosto">
          <label htmlFor={`${id}-patente`}>Patente, si la sabe</label>
          <input
            id={`${id}-patente`}
            value={plate}
            onChange={(e) => setPlate(e.target.value)}
            maxLength={12}
            autoCapitalize="characters"
          />
        </div>
      )}
      <div className="campo">
        <label htmlFor={`${id}-notas`}>Observaciones</label>
        <input id={`${id}-notas`} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />
      </div>
      <p className="apagado">Vale hoy, para un solo ingreso, a nombre de quien avisó. El vecino la ve en su portal.</p>
      <ErrorNote message={error} />
      <div className="acciones">
        <button type="submit" className="boton dorado" disabled={pending}>
          Cargar la invitación de hoy
        </button>
        <button type="button" className="boton chico secundario" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
