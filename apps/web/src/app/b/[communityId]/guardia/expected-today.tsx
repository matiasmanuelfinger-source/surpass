'use client';

import { useId, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  AUTHORIZATION_CATEGORY_LABEL,
  AUTHORIZATION_STATE_LABEL,
  CATEGORY_LABEL,
  KIND_LABEL,
  describeValidity,
} from '@/lib/labels';
import type { Authorizer, LookupAuthorization, VisitCategory } from '@/lib/types';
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
                {a.companionOf && <span className="etiqueta">Acompaña a {a.companionOf.guestName}</span>}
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
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Authorizer[] | null>(null);
  const [caller, setCaller] = useState<Authorizer | null>(null);
  const [guestName, setGuestName] = useState('');
  const [guestDocument, setGuestDocument] = useState('');
  const [category, setCategory] = useState<VisitCategory>('visit');
  const [byVehicle, setByVehicle] = useState(false);
  const [plate, setPlate] = useState('');
  const [notes, setNotes] = useState('');
  const { pending, error, run, setError } = useSubmit();

  /** Se busca al vecino como en la portería: por nombre, por UF o por el teléfono del que llamó. */
  function findCaller() {
    if (search.trim() === '') return;
    void run(async () => {
      setFound(await api<Authorizer[]>('GET', `${base}/guard/authorizers?q=${encodeURIComponent(search.trim())}`));
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!caller) return setError('Buscá y elegí al vecino que avisó.');
    void run(async () => {
      onDone(
        await api<LookupAuthorization>('POST', `${base}/guard/phone-invitations`, {
          lotId: caller.lotId,
          calledByPersonId: caller.personId,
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
      {caller ? (
        <div className="ficha-lote">
          <span>
            Avisó <strong>{caller.fullName}</strong>, {KIND_LABEL[caller.kind].toLowerCase()} de la UF {caller.lotCode}
          </span>
          <button type="button" className="boton chico secundario" onClick={() => setCaller(null)}>
            Cambiar
          </button>
        </div>
      ) : (
        <div className="campo">
          <label htmlFor={`${id}-vecino`}>Vecino que avisó</label>
          <div className="buscador-fila">
            <input
              id={`${id}-vecino`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  findCaller();
                }
              }}
              placeholder="Nombre, UF o teléfono"
              autoComplete="off"
            />
            <button type="button" className="boton chico" disabled={pending} onClick={findCaller}>
              Buscar vecino
            </button>
          </div>
          {found !== null &&
            (found.length === 0 ? (
              <span className="apagado">No hay un residente vigente con ese nombre, UF o teléfono.</span>
            ) : (
              <ul className="vecinos" aria-label="Vecinos encontrados">
                {found.map((option) => (
                  <li key={`${option.lotId}-${option.personId}`}>
                    <button
                      type="button"
                      className="boton chico secundario"
                      aria-label={`Avisó ${option.fullName}, UF ${option.lotCode}`}
                      onClick={() => setCaller(option)}
                    >
                      <strong>{option.fullName}</strong>
                      <span>
                        UF {option.lotCode} · {KIND_LABEL[option.kind]}
                        {option.phone ? ` · ${option.phone}` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ))}
        </div>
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
