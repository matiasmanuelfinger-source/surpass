'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { AUTHORIZATION_CATEGORY_LABEL, KIND_LABEL, formatDocument, formatTime } from '@/lib/labels';
import {
  OfflineAuthorization,
  OfflineEntry,
  OfflinePackage,
  OfflinePerson,
  OfflineRecord,
  OfflineSearch,
  blockFor,
  bookingsAt,
  insideNow,
  newClientId,
  searchOffline,
  checkQr,
} from '@/lib/offline';
import type { LookupEventGuest, LookupWorker } from '@/lib/types';
import { TodayBookings } from './today-bookings';

type Visit = {
  fullName: string;
  documentNumber: string;
  lotId: string;
  plate: string;
  category: 'visit' | 'delivery' | 'service';
};

const CATEGORY_OPTIONS: { value: Visit['category']; label: string }[] = [
  { value: 'visit', label: 'Visita' },
  { value: 'delivery', label: 'Delivery' },
  { value: 'service', label: 'Servicio' },
];

/**
 * El puesto mientras no hay conexión con el servidor: busca en los datos bajados, anota los
 * ingresos y las salidas en esta computadora y los muestra como pendientes hasta que se suban.
 */
export function OfflineDesk({
  pkg,
  queue,
  onRecord,
}: {
  pkg: OfflinePackage;
  queue: OfflineRecord[];
  onRecord: (record: OfflineRecord) => void;
}) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<OfflineSearch | null>(null);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const inside = useMemo(() => insideNow(pkg, queue), [pkg, queue]);
  // Se recalcula con cada cambio de la pantalla: alcanza para pasar de «Por empezar» a «En uso».
  const bookings = bookingsAt(pkg, new Date());

  useEffect(() => {
    if (visit === null) input.current?.focus();
  }, [visit]);

  const method = (): OfflineEntry['method'] => (result?.qr === 'ok' ? 'qr' : result?.scan ? 'dni_scan' : 'manual');

  const done = (message: string) => {
    setNotice(message);
    setError(null);
    setResult(null);
    setVisit(null);
    setQuery('');
  };

  /** Anota un ingreso, salvo que la persona figure bloqueada en los datos bajados. */
  function enter(
    entry: Omit<OfflineEntry, 'kind' | 'clientId' | 'occurredAt' | 'method'>,
    documentNumber: string | null,
  ) {
    const block = blockFor(pkg, { personId: entry.personId ?? null, documentNumber, plate: entry.plate ?? null });
    if (block) {
      setError(
        `${entry.fullName} tiene prohibido el ingreso: ${block.reason}. No registres el ingreso; avisale al jefe de seguridad.`,
      );
      return;
    }
    onRecord({
      kind: 'entry',
      clientId: newClientId(),
      occurredAt: new Date().toISOString(),
      method: method(),
      ...entry,
    });
    done(
      `Ingreso anotado sin conexión: ${entry.fullName}, UF ${entry.lotCode}. Se sube solo cuando vuelva la conexión.`,
    );
  }

  function exit(record: Omit<Extract<OfflineRecord, { kind: 'exit' }>, 'kind' | 'clientId' | 'occurredAt'>) {
    onRecord({ kind: 'exit', clientId: newClientId(), occurredAt: new Date().toISOString(), ...record });
    done(`Salida anotada sin conexión: ${record.fullName}.`);
  }

  const lotCode = (lotId: string) => pkg.lots.find((l) => l.lotId === lotId)?.code ?? '';
  const scanned = result?.scan ?? null;

  function personEntry(person: OfflinePerson, lotId: string) {
    enter(
      { fullName: person.fullName, personId: person.personId, lotId, lotCode: lotCode(lotId), basis: 'registry' },
      person.documentNumber,
    );
  }

  function authorizationEntry(a: OfflineAuthorization) {
    const fullName = scanned?.fullName ?? a.guestName;
    const documentNumber = scanned?.documentNumber ?? a.guestDocument;
    enter(
      {
        fullName,
        visitor: { fullName, documentNumber },
        lotId: a.lotId,
        lotCode: a.lotCode,
        plate: a.plate ?? undefined,
        basis: 'authorization',
        authorizationId: a.authorizationId,
      },
      documentNumber,
    );
  }

  function workerEntry(w: LookupWorker) {
    enter(
      {
        fullName: w.fullName,
        visitor: { fullName: w.fullName, documentNumber: w.documentNumber },
        lotId: w.lotId,
        lotCode: w.lotCode,
        basis: 'work',
        workerId: w.workerId,
      },
      w.documentNumber,
    );
  }

  function guestEntry(g: LookupEventGuest) {
    const documentNumber = g.documentNumber ?? scanned?.documentNumber ?? null;
    enter(
      {
        fullName: g.fullName,
        visitor: { fullName: g.fullName, documentNumber },
        lotId: g.lotId,
        lotCode: g.lotCode,
        basis: 'event',
        eventGuestId: g.guestId,
      },
      documentNumber,
    );
  }

  async function search() {
    const text = query.trim();
    if (text === '') return;
    setNotice(null);
    setError(null);
    setVisit(null);
    const found = searchOffline(pkg, text);
    if (found.qr !== null) {
      // Sin conexión también se verifica que el QR lo firmó SurPass para este barrio.
      const check = await checkQr(text, pkg.qrPublicKey, pkg.communityId);
      if (check === 'invalid' || check === 'other_community') {
        setResult({ ...found, qr: check, authorizations: [] });
        return;
      }
    }
    setResult(found);
  }

  function newVisit() {
    const digits = query.replace(/[\s.]/g, '');
    setVisit({
      fullName: scanned?.fullName ?? (/\d/.test(query) ? '' : query.trim()),
      documentNumber: scanned?.documentNumber ?? (/^\d{6,9}$/.test(digits) ? digits : ''),
      lotId: '',
      plate: '',
      category: 'visit',
    });
  }

  const pending = [...queue].reverse();

  return (
    <div className="puesto-cuerpo">
      <div className="puesto-principal">
        {notice && (
          <p className="aviso exito" role="status">
            {notice}
          </p>
        )}
        <ErrorNote message={error} />

        {visit ? (
          <VisitForm
            pkg={pkg}
            visit={visit}
            onChange={setVisit}
            onCancel={() => setVisit(null)}
            onSubmit={(answeredByPersonId) =>
              enter(
                {
                  fullName: visit.fullName.trim(),
                  visitor: { fullName: visit.fullName.trim(), documentNumber: visit.documentNumber.trim() || null },
                  lotId: visit.lotId,
                  lotCode: lotCode(visit.lotId),
                  plate: visit.plate.trim() || undefined,
                  category: visit.category,
                  basis: 'phone',
                  answeredByPersonId,
                },
                visit.documentNumber.trim() || null,
              )
            }
          />
        ) : (
          <>
            <form
              className="buscador"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                void search();
              }}
            >
              <label htmlFor="buscar-sin-conexion">Quién entra o sale</label>
              <div className="buscador-fila">
                <input
                  id="buscar-sin-conexion"
                  enterKeyHint="search"
                  ref={input}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Nombre, DNI, patente, UF o código QR"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={500}
                />
                <button type="submit" className="boton grande">
                  Buscar
                </button>
              </div>
              <small>Se busca en los datos bajados a esta computadora.</small>
            </form>

            {result && (
              <div className="resultados" aria-live="polite">
                {result.qr === 'invalid' && (
                  <p className="aviso error" role="alert">
                    Ese código no es una invitación de SurPass o está dañado. Pedile al invitado que abra de nuevo su
                    enlace, o buscalo por nombre.
                  </p>
                )}
                {result.qr === 'other_community' && (
                  <p className="aviso error" role="alert">
                    Ese código es de una invitación para otro barrio. Acá no sirve.
                  </p>
                )}
                {result.qr === 'unknown' && (
                  <p className="aviso error" role="alert">
                    Ese QR no figura en los datos bajados. Buscá al invitado por nombre o DNI, o consultá a la UF por
                    teléfono.
                  </p>
                )}
                {result.blocks.map((block) => (
                  <article
                    key={block.id}
                    className="resultado bloqueado"
                    aria-label={`${block.fullName} tiene prohibido el ingreso`}
                  >
                    <div>
                      <p className="etiqueta roja">No puede entrar</p>
                      <h3>{block.fullName}</h3>
                      <p>
                        <strong>Motivo:</strong> {block.reason}
                      </p>
                      <p className="apagado">No registres el ingreso. Si insiste, avisale al jefe de seguridad.</p>
                    </div>
                  </article>
                ))}
                {result.authorizations.map((a) => (
                  <article key={a.authorizationId} className="resultado autorizado">
                    <div>
                      <h3>{a.guestName}</h3>
                      <p>
                        {a.guestDocument && <>DNI {formatDocument(a.guestDocument)} · </>}
                        {AUTHORIZATION_CATEGORY_LABEL[a.category]} con invitación de {a.invitedBy} · UF {a.lotCode}
                      </p>
                      {a.plate && <span className="patente">{a.plate}</span>}
                    </div>
                    <button
                      type="button"
                      className="boton dorado"
                      aria-label={`Registrar ingreso de ${a.guestName} con su invitación`}
                      onClick={() => authorizationEntry(a)}
                    >
                      Registrar ingreso
                    </button>
                  </article>
                ))}
                {result.workers.map((w) => (
                  <article key={w.workerId} className="resultado autorizado">
                    <div>
                      <h3>{w.fullName}</h3>
                      <p>
                        DNI {formatDocument(w.documentNumber)} · obra de la UF {w.lotCode}: {w.description} (
                        {w.contractor}), de {w.timeFrom} a {w.timeUntil}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="boton dorado"
                      aria-label={`Registrar ingreso de ${w.fullName} a la obra`}
                      onClick={() => workerEntry(w)}
                    >
                      Registrar ingreso
                    </button>
                  </article>
                ))}
                {result.eventGuests.map((g) => (
                  <article key={g.guestId} className="resultado autorizado">
                    <div>
                      <h3>{g.fullName}</h3>
                      <p>
                        {g.documentNumber && <>DNI {formatDocument(g.documentNumber)} · </>}
                        Invitado a {g.title}, de {g.createdByName} · {g.place ? `${g.place} (UF ${g.lotCode})` : `UF ${g.lotCode}`}, de {g.timeFrom} a {g.timeUntil}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="boton dorado"
                      aria-label={`Registrar ingreso de ${g.fullName} al evento`}
                      onClick={() => guestEntry(g)}
                    >
                      Registrar ingreso
                    </button>
                  </article>
                ))}
                {result.persons.map((person) => (
                  <article key={person.personId} className="resultado autorizado">
                    <div>
                      <h3>{person.fullName}</h3>
                      <p>
                        {person.documentNumber && <>DNI {formatDocument(person.documentNumber)} · </>}
                        {person.links.map((l) => `${KIND_LABEL[l.kind]} de la UF ${l.lotCode}`).join(' · ')}
                      </p>
                    </div>
                    <div className="acciones">
                      {person.links.map((l) => (
                        <button
                          key={`entra-${l.lotId}`}
                          type="button"
                          className="boton"
                          aria-label={`Registrar ingreso de ${person.fullName} a la UF ${l.lotCode}`}
                          onClick={() => personEntry(person, l.lotId)}
                        >
                          Entra a la UF {l.lotCode}
                        </button>
                      ))}
                      {person.links
                        .filter((l) => l.resident)
                        .map((l) => (
                          <button
                            key={`sale-${l.lotId}`}
                            type="button"
                            className="boton secundario"
                            aria-label={`Registrar salida de ${person.fullName} de la UF ${l.lotCode}`}
                            onClick={() =>
                              exit({ fullName: person.fullName, personId: person.personId, lotId: l.lotId })
                            }
                          >
                            Sale
                          </button>
                        ))}
                    </div>
                  </article>
                ))}
                {result.qr === null && (
                  <article className="resultado a-consultar">
                    <div>
                      <h3>¿Es una visita que no figura?</h3>
                      <p>
                        Llamá a la UF por teléfono. Si te autoriza, anotá el ingreso con el nombre de quien atendió.
                      </p>
                    </div>
                    <button type="button" className="boton secundario" onClick={newVisit}>
                      Anotar visita autorizada por teléfono
                    </button>
                  </article>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <aside className="puesto-lateral">
        <section aria-labelledby="adentro-sin-conexion">
          <h2 id="adentro-sin-conexion">
            Adentro ahora <span className="cuenta">{inside.length}</span>
          </h2>
          {inside.length === 0 ? (
            <p className="apagado">No hay visitas adentro.</p>
          ) : (
            <ul className="adentro">
              {inside.map((item) => (
                <li key={item.key}>
                  <div>
                    <strong>{item.fullName}</strong>
                    <span className="apagado">
                      UF {item.lotCode} · desde las {formatTime(item.since)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="boton chico secundario"
                    aria-label={`Registrar salida de ${item.fullName}`}
                    onClick={() =>
                      exit({ fullName: item.fullName, entryId: item.entryId, entryClientId: item.entryClientId })
                    }
                  >
                    Registrar salida
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {bookings.length > 0 && <TodayBookings bookings={bookings} title="Reservas" />}
        <section aria-labelledby="pendientes-titulo">
          <h2 id="pendientes-titulo">
            Para subir <span className="cuenta">{queue.length}</span>
          </h2>
          {pending.length === 0 ? (
            <p className="apagado">Todavía no anotaste nada sin conexión.</p>
          ) : (
            <ol className="ultimos" aria-label="Anotado sin conexión">
              {pending.map((r) => (
                <li key={r.clientId}>
                  <time dateTime={r.occurredAt}>{formatTime(r.occurredAt)}</time>
                  <span className={`sentido ${r.kind === 'entry' ? 'entro' : 'salio'}`}>
                    {r.kind === 'entry' ? 'Entró' : 'Salió'}
                  </span>
                  <span>
                    {r.fullName}
                    {r.kind === 'entry' && <span className="apagado"> · UF {r.lotCode}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </aside>
    </div>
  );
}

/** Visita que no figura: la UF autorizó por teléfono y se anota quién atendió. */
function VisitForm({
  pkg,
  visit,
  onChange,
  onCancel,
  onSubmit,
}: {
  pkg: OfflinePackage;
  visit: Visit;
  onChange: (visit: Visit) => void;
  onCancel: () => void;
  onSubmit: (answeredByPersonId: string) => void;
}) {
  const [answeredBy, setAnsweredBy] = useState('');
  const residents = pkg.persons.filter((p) => p.links.some((l) => l.lotId === visit.lotId && l.resident));
  const ready = visit.fullName.trim() !== '' && visit.lotId !== '' && residents.some((p) => p.personId === answeredBy);
  const set = (over: Partial<Visit>) => onChange({ ...visit, ...over });
  return (
    <form
      className="ficha"
      aria-labelledby="visita-sin-conexion"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSubmit(answeredBy);
      }}
    >
      <h2 id="visita-sin-conexion">Visita autorizada por teléfono</h2>
      <div className="ficha-fila">
        <div className="campo">
          <label htmlFor="sc-nombre">Nombre y apellido</label>
          <input
            id="sc-nombre"
            value={visit.fullName}
            maxLength={120}
            onChange={(e) => set({ fullName: e.target.value })}
          />
        </div>
        <div className="campo angosto">
          <label htmlFor="sc-dni">DNI (opcional)</label>
          <input
            id="sc-dni"
            value={visit.documentNumber}
            maxLength={15}
            onChange={(e) => set({ documentNumber: e.target.value })}
          />
        </div>
      </div>
      <div className="ficha-fila">
        <div className="campo angosto">
          <label htmlFor="sc-uf">UF</label>
          <select
            id="sc-uf"
            value={visit.lotId}
            onChange={(e) => {
              setAnsweredBy('');
              set({ lotId: e.target.value });
            }}
          >
            <option value="">Elegí la UF</option>
            {pkg.lots.map((l) => (
              <option key={l.lotId} value={l.lotId}>
                UF {l.code}
              </option>
            ))}
          </select>
        </div>
        <div className="campo angosto">
          <label htmlFor="sc-tipo">Tipo</label>
          <select
            id="sc-tipo"
            value={visit.category}
            onChange={(e) => set({ category: e.target.value as Visit['category'] })}
          >
            {CATEGORY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="campo angosto">
          <label htmlFor="sc-patente">Patente (opcional)</label>
          <input id="sc-patente" value={visit.plate} maxLength={10} onChange={(e) => set({ plate: e.target.value })} />
        </div>
      </div>
      {visit.lotId !== '' &&
        (residents.length === 0 ? (
          <p className="aviso error">
            La UF no tiene residentes en los datos bajados: no se puede autorizar sin conexión.
          </p>
        ) : (
          <fieldset className="consulta">
            <legend>Llamá a la UF y marcá quién atendió</legend>
            {residents.map((p) => (
              <label key={p.personId}>
                <input
                  type="radio"
                  name="sc-atendio"
                  value={p.personId}
                  checked={answeredBy === p.personId}
                  onChange={() => setAnsweredBy(p.personId)}
                />
                <span>
                  <strong>{p.fullName}</strong>
                  <span className="apagado">
                    {' '}
                    · {KIND_LABEL[p.links.find((l) => l.lotId === visit.lotId)?.kind ?? 'owner']}
                  </span>
                </span>
                <span className="telefono">{p.phone ?? 'Sin teléfono cargado'}</span>
              </label>
            ))}
          </fieldset>
        ))}
      <div className="acciones">
        <button type="submit" className="boton" disabled={!ready}>
          Registrar ingreso autorizado por teléfono
        </button>
        <button type="button" className="boton secundario" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
