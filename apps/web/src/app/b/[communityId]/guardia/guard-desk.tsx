'use client';

import { CameraScan } from '@/components/camera-scan';
import { InsideFilters } from '@/components/inside-filters';
import { beep } from '@/lib/beep';
import { filterInside, vehicleGroups, type InsideFilter } from '@/lib/inside';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { ApiError, api, panel, useSubmit } from '@/lib/client';
import {
  EVENT_GUEST_STATE_LABEL,
  WORKER_STATE_LABEL,
  weekdaysText,
  AUTHORIZATION_CATEGORY_LABEL,
  AUTHORIZATION_STATE_LABEL,
  CATEGORY_LABEL,
  KIND_LABEL,
  describeValidity,
  dayOf,
  formatDate,
  formatDocument,
  formatMinutes,
  formatTime,
  formatDayTime,
  RATING_LABEL,
  RATING_TAG,
  TRADE_LABEL,
} from '@/lib/labels';
import { BehaviorNotes } from '@/components/third-party-file';
import { useLive } from '@/lib/live';
import { SyncReport, forgetOfflineData, useOfflinePost } from '@/lib/offline-client';
import type {
  DeviceRead,
  CommunityEvent,
  GuardBooking,
  Device,
  LookupEventGuest,
  LookupWorker,
  Emergency,
  ConsultationRequest,
  Handover,
  InsideEntry,
  CurfewRules,
  LookupAuthorization,
  LookupPerson,
  LookupResult,
  Movement,
  MovementList,
  Shift,
  ShiftSummary,
  VisitCategory,
} from '@/lib/types';
import { LogbookItem } from '../novedades/logbook-view';
import { EmergencyAlerts } from './emergency-alerts';
import { EntryDraft, EntryForm } from './entry-form';
import { ExpectedToday } from './expected-today';
import { GroupMember, GroupTray } from './group-entry';
import { DevicePanel } from './device-panel';
import { OfflineDesk } from './offline-desk';
import { TodayBookings } from './today-bookings';
import { LATEST_SHOWN } from './settings';

const blankDraft = (over: Partial<EntryDraft> = {}): EntryDraft => ({
  person: null,
  fullName: '',
  documentNumber: '',
  lot: null,
  plate: '',
  method: 'manual',
  authorization: null,
  ...over,
});

/** Ficha de quien entra con una invitación: sus datos salen de lo que cargó la UF o el invitado. */
const authorizationDraft = (authorization: LookupAuthorization, over: Partial<EntryDraft> = {}): EntryDraft =>
  blankDraft({
    fullName: authorization.guestName,
    documentNumber: authorization.guestDocument ?? '',
    lot: { lotId: authorization.lotId, code: authorization.lotCode },
    plate: authorization.plate ?? '',
    vehicle: authorization.vehicle ?? '',
    authorization,
    ...over,
  });

/** Ficha de una visita por la que ya se consultó al lote: se retoma con los datos que vio el residente. */
const consultationDraft = (request: ConsultationRequest): EntryDraft =>
  blankDraft({
    person: request.personId
      ? { personId: request.personId, fullName: request.fullName, documentNumber: request.documentNumber, curfewTime: null, insuranceUntil: null, links: [], inside: null }
      : null,
    fullName: request.fullName,
    documentNumber: request.documentNumber ?? '',
    lot: { lotId: request.lotId, code: request.lotCode },
    plate: request.plate ?? '',
    consultation: request,
  });

/**
 * El seguro o ART de alguien del padrón, como lo ve el puesto. Si el barrio lo pide, a un empleado o
 * proveedor sin seguro al día se le avisa que no puede entrar.
 */
function insuranceLabel(person: LookupPerson, current: LookupPerson['links'], required: boolean) {
  const expired = !person.insuranceUntil || person.insuranceUntil < dayOf(new Date());
  const needs =
    required && current.some((l) => l.kind === 'employee' || l.kind === 'provider') && !current.some((l) => l.resident);
  if (needs && expired) {
    return (
      <p className="etiqueta roja">
        {person.insuranceUntil ? `Seguro o ART vencido el ${formatDate(person.insuranceUntil)}` : 'Sin seguro ni ART cargado'}
        : el barrio no lo deja entrar
      </p>
    );
  }
  if (!person.insuranceUntil) return null;
  return expired ? (
    <p className="etiqueta roja">Seguro o ART vencido el {formatDate(person.insuranceUntil)}</p>
  ) : (
    <p className="etiqueta verde">Seguro o ART hasta el {formatDate(person.insuranceUntil)}</p>
  );
}

/** Lo que más entra por la portería, para abrir la ficha con un toque. */
const ENTRY_TILES: { category: VisitCategory | 'work'; label: string; hint: string }[] = [
  { category: 'visit', label: 'Visita', hint: 'Familia y amigos de una UF' },
  { category: 'provider', label: 'Proveedor', hint: 'Gas, agua, materiales, mudanzas' },
  { category: 'delivery', label: 'Delivery', hint: 'Comida, compras y paquetes' },
  { category: 'service', label: 'Servicio', hint: 'Jardinería, pileta, plomería' },
  { category: 'work', label: 'Personal de obra', hint: 'Obreros de una obra cargada' },
];

const CONSULTATION_STATE_TEXT: Partial<Record<ConsultationRequest['state'], string>> = {
  waiting: 'Esperando respuesta',
  approved: 'Aprobó',
  rejected: 'Rechazó',
};

/** Mesa de trabajo del guardia: buscar, registrar el ingreso o la salida y ver quién está adentro. */
export function GuardDesk({
  communityId,
  shift,
  initialInside,
  initialList,
  initialConsultations,
  initialHandover,
  initialEmergencies,
  initialEvents,
  initialBookings,
  initialExpected,
  curfew,
  devices,
  canOverride,
  communityName,
}: {
  communityId: string;
  shift: Shift;
  initialInside: InsideEntry[];
  initialList: MovementList;
  initialConsultations: ConsultationRequest[];
  initialHandover: Handover;
  initialEmergencies: Emergency[];
  initialEvents: CommunityEvent[];
  initialBookings: GuardBooking[];
  initialExpected: LookupAuthorization[];
  curfew: CurfewRules;
  devices: Device[];
  canOverride: boolean;
  communityName: string;
}) {
  const base = `/communities/${communityId}`;
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<LookupResult | null>(null);
  const [searched, setSearched] = useState('');
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** El guardia eligió Personal de obra en el tablero: la búsqueda es por obrero. */
  const [workSearch, setWorkSearch] = useState(false);
  // Ingreso de varios juntos: null mientras no se arma un grupo.
  const [group, setGroup] = useState<GroupMember[] | null>(null);
  // Lectura de un equipo que la guardia está completando («Asistir»).
  const [assisting, setAssisting] = useState<DeviceRead | null>(null);
  const [insideFilter, setInsideFilter] = useState<InsideFilter>({});
  const assist = assisting ? { deviceReadId: assisting.id } : {};
  // Salida de varios juntos: los ingresos elegidos en «Adentro ahora».
  const [leaving, setLeaving] = useState<string[]>([]);
  const [summary, setSummary] = useState<ShiftSummary | null>(null);
  const [handover, setHandover] = useState(initialHandover);
  /** Al cerrar el turno se abre un panel para dejarle una nota al que sigue. */
  const [closing, setClosing] = useState(false);
  const [handoverNote, setHandoverNote] = useState('');
  const search = useSubmit();
  const action = useSubmit();
  const input = useRef<HTMLInputElement>(null);
  /** La última búsqueda pedida: si una anterior contesta después, su respuesta ya no sirve. */
  const lookupTicket = useRef(0);

  const closed = summary !== null;
  const inside = useLive<InsideEntry[]>(closed ? null : `${base}/movements/inside`, initialInside);
  const pastCurfew = inside.data.filter((entry) => entry.pastCurfew);
  // Suena una vez por cada persona que pasa el toque de queda mientras el puesto está abierto.
  const curfewHeard = useRef(new Set<string>());
  useEffect(() => {
    const fresh = pastCurfew.filter((entry) => !curfewHeard.current.has(entry.entryId));
    for (const entry of fresh) curfewHeard.current.add(entry.entryId);
    if (fresh.length > 0) beep(660, 0.6);
  }, [pastCurfew]);
  const list = useLive<MovementList>(closed ? null : `${base}/movements?limit=${LATEST_SHOWN}`, initialList);
  const consultations = useLive<ConsultationRequest[]>(closed ? null : `${base}/consultation-requests`, initialConsultations);
  // Los eventos cambian poco: alcanza con mirar cada medio minuto quién va llegando.
  const events = useLive<CommunityEvent[]>(closed ? null : `${base}/guard/events`, initialEvents, 30_000);
  // Las reservas se arman con anticipación: con mirar cada minuto alcanza.
  const bookings = useLive<GuardBooking[]>(closed ? null : `${base}/guard/bookings`, initialBookings, 60_000);
  // Las invitaciones se cargan durante el día: cada medio minuto se mira si hay alguna nueva.
  const expected = useLive<LookupAuthorization[]>(closed ? null : `${base}/guard/expected`, initialExpected, 30_000);
  // Sin conexión con el servidor el puesto sigue con los datos bajados y anota lo que registra.
  const offline = useOfflinePost(communityId, !closed && inside.stale);
  const workingOffline = !closed && !offline.connected && offline.pkg !== null;
  const recordedOffline = offline.report?.recorded ?? 0;

  // Lo que se subió al volver la conexión aparece enseguida en las listas.
  useEffect(() => {
    if (recordedOffline === 0) return;
    void inside.refresh();
    void list.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordedOffline]);

  // Al volver a la búsqueda el cursor queda en el campo, listo para el próximo.
  useEffect(() => {
    if (draft === null && !closed) input.current?.focus();
  }, [draft, closed]);

  /** Si el turno se cerró desde otro lado, la pantalla vuelve a pedir que se tome un puesto. */
  const guard = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiError && (err.detail as { code?: string } | null)?.code === 'no_shift') {
        window.location.reload();
        return;
      }
      throw err;
    }
  };

  const backToSearch = (message: string | null) => {
    setDraft(null);
    setAssisting(null);
    setQuery('');
    setResult(null);
    setNotice(message);
    setWorkSearch(false);
    void inside.refresh();
    void list.refresh();
    void consultations.refresh();
    void expected.refresh();
  };

  function lookup(typed = query) {
    const text = typed.trim();
    if (text === '') return;
    setNotice(null);
    const ticket = ++lookupTicket.current;
    void search.run(() =>
      guard(async () => {
        const found = await api<LookupResult>('POST', `${base}/guard/lookup`, { query: text });
        if (ticket !== lookupTicket.current) return;
        setSearched(text);
        // Un QR vigente va directo a la ficha: la invitación ya dice quién es y a qué UF va.
        if (found.qr === 'ok' && found.inside.length === 0 && found.authorizations[0]?.state === 'valid') {
          setDraft(authorizationDraft(found.authorizations[0], { method: 'qr' }));
          setResult(null);
          return;
        }
        // Una lectura de DNI va directo a la ficha: es una sola persona y no hay nada que elegir,
        // salvo que tenga una invitación a su nombre.
        if (found.scan && found.inside.length === 0 && found.authorizations.length === 0) {
          const person = found.persons.length === 1 ? found.persons[0] : null;
          setDraft(
            blankDraft({
              person,
              fullName: found.scan.fullName,
              documentNumber: found.scan.documentNumber,
              method: 'dni_scan',
            }),
          );
          setResult(null);
          return;
        }
        setResult(found);
      }),
    );
  }

  /** Un obrero con su obra en regla entra en un toque: la obra ya dice a qué UF va y en qué horario. */
  const registerWorker = (worker: LookupWorker) =>
    action.run(() =>
      guard(async () => {
        await api<Movement>('POST', `${base}/movements/entries`, {
          visitor: { fullName: worker.fullName, documentNumber: worker.documentNumber },
          lotId: worker.lotId,
          workerId: worker.workerId,
          plate: plateFromSearch,
          method: result?.scan ? 'dni_scan' : 'manual',
          ...(assisting?.direction === 'entry' ? assist : {}),
        });
        backToSearch(`Ingreso registrado: ${worker.fullName}, obra de la UF ${worker.lotCode}.`);
      }),
    );

  /**
   * Un invitado de un evento del día entra en un toque: el evento ya dice a qué UF va. Si en la
   * lista no tiene documento, se anota el que muestra en la puerta.
   */
  const registerEventGuest = (guest: LookupEventGuest, shownDocument: string | null) =>
    action.run(() =>
      guard(async () => {
        await api<Movement>('POST', `${base}/movements/entries`, {
          visitor: { fullName: guest.fullName, documentNumber: guest.documentNumber ?? shownDocument },
          lotId: guest.lotId,
          eventGuestId: guest.guestId,
          plate: plateFromSearch,
          method: result?.scan ? 'dni_scan' : 'manual',
          ...(assisting?.direction === 'entry' ? assist : {}),
        });
        backToSearch(`Ingreso registrado: ${guest.fullName}, invitado a ${guest.title} en la UF ${guest.lotCode}.`);
        void events.refresh();
      }),
    );

  const registerExit = (body: Record<string, unknown>, who: string) =>
    action.run(() =>
      guard(async () => {
        await api<Movement>('POST', `${base}/movements/exits`, {
          ...body,
          ...(assisting?.direction === 'exit' ? assist : {}),
        });
        backToSearch(`Salida registrada: ${who}.`);
      }),
    );

  /** Salen juntos los elegidos en «Adentro ahora» o los de un vehículo: todos o ninguno. */
  const registerGroupExit = (picked?: { entryId: string; fullName: string }[]) =>
    action.run(() =>
      guard(async () => {
        const chosen = picked ?? inside.data.filter((entry) => leaving.includes(entry.entryId));
        try {
          await api<Movement[]>('POST', `${base}/movements/exits/batch`, {
            exits: chosen.map((entry) => ({ entryId: entry.entryId })),
          });
        } catch (err) {
          const index = err instanceof ApiError ? (err.detail as { index?: number } | null)?.index : undefined;
          if (typeof index === 'number' && chosen[index]) {
            throw new Error(`No salió nadie. ${chosen[index].fullName}: ${(err as ApiError).message}`);
          }
          throw err;
        }
        setLeaving([]);
        backToSearch(`Salida registrada de ${chosen.length} juntos: ${chosen.map((e) => e.fullName).join(', ')}.`);
      }),
    );

  const closeShift = () =>
    action.run(async () => {
      const done = await api<Shift & { summary: ShiftSummary }>('POST', `${base}/shifts/current/close`, { handoverNote });
      setSummary(done.summary);
    });

  const receiveShift = () =>
    action.run(() =>
      guard(async () => {
        setHandover(await api<Handover>('POST', `${base}/shifts/current/handover/read`));
        setNotice('Quedó constancia de que recibiste el turno y leíste sus novedades.');
      }),
    );

  async function logout() {
    forgetOfflineData();
    await panel('DELETE', '/api/session').catch(() => undefined);
    window.location.assign(summary ? '/ingresar?cerrado=turno' : '/ingresar');
  }

  if (summary) {
    return (
      <>
        <div className="encabezado">
          <div>
            <h1>Turno cerrado</h1>
            <p>
              {shift.guardPostName}, {shift.gateName}. Empezó a las {formatTime(shift.startedAt)}.
            </p>
          </div>
        </div>
        <dl className="resumen">
          <div>
            <dt>Ingresos</dt>
            <dd>{summary.entries}</dd>
          </div>
          <div>
            <dt>Egresos</dt>
            <dd>{summary.exits}</dd>
          </div>
          <div>
            <dt>Visitas rechazadas</dt>
            <dd>{summary.rejections}</dd>
          </div>
          <div>
            <dt>Quedan adentro</dt>
            <dd>{summary.inside}</dd>
          </div>
          <div>
            <dt>Novedades en el libro</dt>
            <dd>{summary.logbookEntries}</dd>
          </div>
        </dl>
        <p className="aviso" role="status" style={{ marginTop: '1.5rem' }}>
          Con el turno se cerró tu sesión en esta computadora. Quien sigue ingresa con su cuenta.
        </p>
        <div className="acciones" style={{ marginTop: '1rem' }}>
          <button type="button" className="boton" onClick={logout}>
            Ir a ingresar
          </button>
        </div>
      </>
    );
  }

  const plateFromSearch = result?.vehicles.length === 1 ? result.vehicles[0].plate : '';
  /** Quien entra con una invitación: si pasó el DNI por el lector, valen los datos leídos. */
  const fromAuthorization = (authorization: LookupAuthorization) =>
    authorizationDraft(
      authorization,
      result?.scan ? { fullName: result.scan.fullName, documentNumber: result.scan.documentNumber, method: 'dni_scan' } : {},
    );
  const scannedOrTyped = (): Partial<EntryDraft> => {
    if (result?.scan) return { fullName: result.scan.fullName, documentNumber: result.scan.documentNumber, method: 'dni_scan' };
    const digits = searched.replace(/[\s.]/g, '');
    if (/^\d{6,9}$/.test(digits)) return { documentNumber: digits };
    return /\d/.test(searched) ? {} : { fullName: searched };
  };

  if (workingOffline && offline.pkg) {
    return (
      <div className="puesto">
        <header className="puesto-barra">
          <div>
            <h1>{shift.guardPostName}</h1>
            <span>
              {shift.gateName} · turno desde las {formatTime(shift.startedAt)}
            </span>
          </div>
        </header>
        <p className="aviso sin-conexion" role="status">
          <strong>Sin conexión con el servidor.</strong> Trabajás con los datos bajados a las{' '}
          {formatTime(offline.pkg.generatedAt)}. Lo que registres queda anotado en esta computadora y se sube solo cuando
          vuelva la conexión. No cierres el navegador ni salgas del sistema.
        </p>
        <OfflineDesk pkg={offline.pkg} queue={offline.queue} onRecord={offline.record} />
      </div>
    );
  }

  return (
    <div className="puesto">
      <header className="puesto-barra">
        <div>
          <h1>{shift.guardPostName}</h1>
          <span>
            {shift.gateName} · turno desde las {formatTime(shift.startedAt)}
          </span>
        </div>
        <div className="acciones">
          <Link href={`/b/${communityId}/novedades`} className="boton chico secundario">
            Libro de novedades
          </Link>
          {!closing && (
            <button
              type="button"
              className="boton chico secundario"
              onClick={() => setClosing(true)}
              disabled={action.pending || offline.queue.length > 0}
              title={offline.queue.length > 0 ? 'Esperá a que se suba lo anotado sin conexión.' : undefined}
            >
              Cerrar turno
            </button>
          )}
        </div>
      </header>

      <EmergencyAlerts communityId={communityId} initial={initialEmergencies} />

      {closing && (
        <section className="cierre" aria-labelledby="cierre-titulo">
          <h2 id="cierre-titulo">Cerrar el turno</h2>
          <div className="campo">
            <label htmlFor="nota-de-traspaso">Nota para el turno que sigue (opcional)</label>
            <textarea
              id="nota-de-traspaso"
              rows={3}
              value={handoverNote}
              onChange={(e) => setHandoverNote(e.target.value)}
              maxLength={2000}
              placeholder="Lo que tiene que saber quien toma el puesto: pendientes, avisos, cosas que no funcionan."
            />
            <small>Queda en el libro de novedades. Quien tome el puesto la ve antes de empezar.</small>
          </div>
          <p className="apagado">Al cerrar el turno se cierra también tu sesión en esta computadora.</p>
          <div className="acciones">
            <button type="button" className="boton peligro" onClick={closeShift} disabled={action.pending}>
              Sí, cerrar el turno
            </button>
            <button type="button" className="boton secundario" onClick={() => setClosing(false)}>
              Cancelar
            </button>
          </div>
        </section>
      )}

      <dl className="contadores" aria-label="Contadores del puesto">
        <div>
          <dt>Visitas adentro</dt>
          <dd>{inside.data.length}</dd>
        </div>
        <div>
          <dt>Vehículos adentro</dt>
          <dd>{inside.data.filter((entry) => entry.plate).length}</dd>
        </div>
        <div className={inside.data.some((entry) => entry.overdue) ? 'alerta' : undefined}>
          <dt>Excedidas</dt>
          <dd>{inside.data.filter((entry) => entry.overdue).length}</dd>
        </div>
        <div className={pastCurfew.length > 0 ? 'alerta' : undefined}>
          <dt>Toque de queda</dt>
          <dd>{pastCurfew.length}</dd>
        </div>
        <div>
          <dt>Esperados hoy</dt>
          <dd>{expected.data.filter((a) => !a.inside).length}</dd>
        </div>
      </dl>
      <div className="puesto-cuerpo">
        <div className="puesto-principal">
          {notice && (
            <p className="aviso exito" role="status">
              {notice}
            </p>
          )}
          <ErrorNote message={action.error} />
          {assisting && (
            <p className="aviso nota asistiendo" role="status" aria-label="Lectura que estás completando">
              <span>
                Completás la lectura de <strong>{assisting.deviceName}</strong> ({assisting.value}, a las{' '}
                {formatTime(assisting.readAt)}). Al registrar el {assisting.direction === 'entry' ? 'ingreso' : 'egreso'}, la
                barrera se abre.
              </span>
              <button type="button" className="boton chico secundario" onClick={() => setAssisting(null)}>
                Dejar la lectura
              </button>
            </p>
          )}
          {!closed && !offline.connected && offline.pkg === null && (
            <p className="aviso error" role="alert">
              Sin conexión con el servidor, y esta computadora todavía no bajó los datos para trabajar sin conexión.
              Registrá a mano en papel hasta que vuelva.
            </p>
          )}
          {offline.queue.length > 0 && offline.connected && (
            <p className="aviso nota" role="status">
              Subiendo lo anotado sin conexión: {offline.queue.length === 1 ? 'queda 1 registro' : `quedan ${offline.queue.length} registros`}.
            </p>
          )}
          {offline.report && <SyncNotice report={offline.report} onClose={offline.dismissReport} />}

          {handover.from && !handover.readAt && (
            <section className="traspaso" aria-labelledby="traspaso-titulo">
              <h2 id="traspaso-titulo">Traspaso de turno</h2>
              <p>
                {handover.from.endedAt
                  ? `${handover.from.guardName} tuvo este puesto desde las ${formatTime(handover.from.startedAt)} hasta las ${formatTime(handover.from.endedAt)}.`
                  : `${handover.from.guardName} tiene este puesto desde las ${formatTime(handover.from.startedAt)} y todavía no cerró su turno.`}{' '}
                {handover.entries.length === 0 ? 'No dejó novedades escritas.' : 'Esto es lo que dejó escrito:'}
              </p>
              {handover.entries.length > 0 && (
                <ol className="libro" aria-label="Novedades del turno anterior">
                  {handover.entries.map((entry) => (
                    <LogbookItem key={entry.id} entry={{ ...entry, handover: null }} communityId={communityId} />
                  ))}
                </ol>
              )}
              <div className="acciones">
                <button type="button" className="boton" disabled={action.pending} onClick={receiveShift}>
                  {handover.entries.length === 0 ? 'Recibí el turno' : 'Recibí el turno y leí las novedades'}
                </button>
              </div>
            </section>
          )}

          {draft ? (
            <EntryForm
              key={`${draft.consultation?.id ?? draft.authorization?.authorizationId ?? draft.person?.personId ?? draft.documentNumber}-${draft.lot?.lotId ?? ''}`}
              communityId={communityId}
              communityName={communityName}
              draft={draft}
              canOverride={canOverride}
              curfew={curfew}
              deviceReadId={assisting?.direction === 'entry' ? assisting.id : null}
              onDone={backToSearch}
              onCancel={() => {
                setDraft(null);
                void consultations.refresh();
              }}
              onUseAuthorization={(authorization, typed) => {
                setDraft(
                  authorizationDraft(authorization, {
                    person: draft.person,
                    fullName: typed.fullName || authorization.guestName,
                    // Lo que guardó la API ya viene normalizado: vale eso antes que lo escrito.
                    documentNumber: authorization.guestDocument || typed.documentNumber,
                    plate: authorization.plate || typed.plate,
                    vehicle: typed.vehicle,
                    method: draft.method,
                  }),
                );
                void expected.refresh();
              }}
            />
          ) : (
            <>
              <form
                className="buscador"
                role="search"
                onSubmit={(event) => {
                  event.preventDefault();
                  lookup();
                }}
              >
                <label htmlFor="buscar-en-puesto">{workSearch ? 'Obrero que entra' : 'Quién entra o sale'}</label>
                <div className="buscador-fila">
                  <input
                    id="buscar-en-puesto"
                    enterKeyHint="search"
                    ref={input}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={workSearch ? 'Nombre o DNI del obrero' : 'Nombre, DNI, patente, UF o código QR'}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={500}
                  />
                  {/* No se apaga mientras busca: un Enter tiene que valer aunque la búsqueda anterior no haya
                      contestado (la que llega tarde se descarta). */}
                  <button type="submit" className="boton grande">
                    Buscar
                  </button>
                </div>
                <small>
                  {workSearch
                    ? 'El puesto te muestra si su obra está en curso y su seguro vigente.'
                    : 'Pasá el DNI o el QR de la invitación por el lector, o escribí y apretá Enter.'}
                </small>
                {!workSearch && (
                  <CameraScan
                    label="Leer el QR de la invitación con la cámara"
                    onCode={(code) => {
                      setQuery(code);
                      lookup(code);
                    }}
                  />
                )}
              </form>
              <ErrorNote message={search.error} />
              {group === null ? (
                <button type="button" className="boton chico secundario" onClick={() => setGroup([])}>
                  Entran varios juntos
                </button>
              ) : (
                <GroupTray
                  communityId={communityId}
                  members={group}
                  method={result?.scan ? 'dni_scan' : 'manual'}
                  onRemove={(key) => setGroup(group.filter((m) => m.key !== key))}
                  onCancel={() => setGroup(null)}
                  onDone={(message) => {
                    setGroup(null);
                    backToSearch(message);
                  }}
                />
              )}

              {result && (
                <Results
                  communityId={communityId}
                  result={result}
                  searched={searched}
                  pending={action.pending}
                  onEntry={(person, lot) => setDraft(blankDraft({ person, lot, plate: plateFromSearch }))}
                  onAuthorizedEntry={(authorization) => setDraft(fromAuthorization(authorization))}
                  onWorkerEntry={(worker) => void registerWorker(worker)}
                  onEventGuestEntry={(guest, document) => void registerEventGuest(guest, document)}
                  onExitEntry={(entryId, who) => registerExit({ entryId }, who)}
                  onVehicleExit={(entries) => void registerGroupExit(entries)}
                  onResidentExit={(person, lotId) =>
                    registerExit({ personId: person.personId, lotId, plate: plateFromSearch }, person.fullName)
                  }
                  onVisit={(lot) => setDraft(blankDraft({ ...scannedOrTyped(), lot, plate: plateFromSearch }))}
                  group={group}
                  onAddToGroup={(member) => {
                    if (group && !group.some((m) => m.key === member.key)) setGroup([...group, member]);
                    setQuery('');
                    setResult(null);
                  }}
                />
              )}
              <section className="tablero" aria-labelledby="tablero-titulo">
                <h2 id="tablero-titulo">¿Qué entra?</h2>
                <div className="tablero-fichas">
                  {ENTRY_TILES.map((tile) => (
                    <button
                      key={tile.category}
                      type="button"
                      className={`ficha-tablero${tile.category === 'work' && workSearch ? ' elegida' : ''}`}
                      onClick={() => {
                        setNotice(null);
                        if (tile.category === 'work') {
                          setWorkSearch(true);
                          input.current?.focus();
                          return;
                        }
                        setWorkSearch(false);
                        setDraft(blankDraft({ category: tile.category }));
                      }}
                    >
                      <strong>{tile.label}</strong>
                      <span>{tile.hint}</span>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>

        <aside className="puesto-lateral">
          {(inside.stale || list.stale || consultations.stale) && (
            <p className="aviso nota" role="status">
              Sin conexión con el servidor. Lo que ves puede estar desactualizado.
            </p>
          )}
          {consultations.data.length > 0 && (
            <section aria-labelledby="consultas-titulo">
              <h2 id="consultas-titulo">
                Consultas a la UF <span className="cuenta">{consultations.data.length}</span>
              </h2>
              <ul className="adentro">
                {consultations.data.map((request) => (
                  <li key={request.id} className={request.state === 'rejected' ? 'excedido' : undefined}>
                    <div>
                      <strong>{request.fullName}</strong>
                      <span className="apagado">
                        {CATEGORY_LABEL[request.category]} · UF {request.lotCode} · desde las {formatTime(request.createdAt)}
                      </span>
                      <span
                        className={`etiqueta ${request.state === 'approved' ? 'verde' : request.state === 'rejected' ? 'roja' : 'dorada'}`}
                      >
                        {CONSULTATION_STATE_TEXT[request.state]}
                        {request.answeredBy ? ` ${request.answeredBy}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`boton chico ${request.state === 'approved' ? 'dorado' : 'secundario'}`}
                      aria-label={`Retomar la consulta por ${request.fullName}`}
                      onClick={() => {
                        setNotice(null);
                        setDraft(consultationDraft(request));
                      }}
                    >
                      Retomar
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ExpectedToday
            communityId={communityId}
            expected={expected.data}
            onEntry={(authorization) => {
              setNotice(null);
              setDraft(authorizationDraft(authorization));
            }}
            onLoaded={(message) => {
              setNotice(message);
              void expected.refresh();
            }}
          />
          {devices.length > 0 && (
            <DevicePanel
              communityId={communityId}
              devices={devices}
              onAssist={(read) => {
                setDraft(null);
                setAssisting(read);
                setQuery(read.value);
                lookup(read.value);
              }}
            />
          )}
          <section aria-labelledby="adentro-titulo">
            <h2 id="adentro-titulo">
              Adentro ahora <span className="cuenta">{inside.data.length}</span>
            </h2>
            {inside.data.length > 0 && (
              <p className="como-llegaron">
                <span>
                  A pie <strong>{inside.data.filter((entry) => !entry.plate && !entry.ridesWithPlate).length}</strong>
                </span>
                <span>
                  En vehículo <strong>{inside.data.filter((entry) => entry.plate).length}</strong>
                </span>
              </p>
            )}
            {pastCurfew.length > 0 && (
              <p className="aviso error" role="alert">
                {pastCurfew.length === 1
                  ? `${pastCurfew[0].fullName} pasó el toque de queda y sigue adentro.`
                  : `${pastCurfew.length} personas pasaron el toque de queda y siguen adentro.`}{' '}
                Avisale a la UF o registrá la salida.
              </p>
            )}
            {leaving.filter((id) => inside.data.some((e) => e.entryId === id)).length > 1 && (
              <button type="button" className="boton dorado" disabled={action.pending} onClick={() => registerGroupExit()}>
                Registrar salida de {leaving.filter((id) => inside.data.some((e) => e.entryId === id)).length} juntos
              </button>
            )}
            {inside.data.length > 0 && (
              <InsideFilters
                communityId={communityId}
                inside={inside.data}
                shown={filterInside(inside.data, insideFilter).length}
                filter={insideFilter}
                onChange={setInsideFilter}
              />
            )}
            {inside.data.length === 0 ? (
              <p className="apagado">No hay visitas adentro.</p>
            ) : (
              <ul className="adentro" aria-label="Quienes están adentro">
                {filterInside(inside.data, insideFilter).map((entry) => (
                  <li key={entry.entryId} className={entry.overdue || entry.pastCurfew ? 'excedido' : undefined}>
                    <div>
                      <strong>{entry.fullName}</strong>
                      <span className="apagado">
                        {CATEGORY_LABEL[entry.category]} · UF {entry.lotCode} · desde las {formatTime(entry.since)}
                      </span>
                      {entry.overdue && entry.maxStayMinutes !== null && (
                        <span className="etiqueta roja">
                          Lleva {formatMinutes(entry.minutesInside)}; el máximo es {formatMinutes(entry.maxStayMinutes)}
                        </span>
                      )}
                      {entry.curfewAt &&
                        (entry.pastCurfew ? (
                          <span className="etiqueta roja">
                            Pasó el toque de queda de las {formatTime(entry.curfewAt)}
                            {entry.minutesPastCurfew ? ` hace ${formatMinutes(entry.minutesPastCurfew)}` : ''}
                          </span>
                        ) : (
                          <span className="apagado">Toque de queda {formatTime(entry.curfewAt)}</span>
                        ))}
                      {entry.plate ? (
                        <span>
                          <span className="patente">{entry.plate}</span>
                          {entry.vehicle && <span className="apagado"> {entry.vehicle}</span>}
                        </span>
                      ) : entry.ridesWithPlate ? (
                        <span className="apagado">
                          Llegó en el vehículo <span className="patente">{entry.ridesWithPlate}</span>
                        </span>
                      ) : (
                        <span className="apagado">A pie</span>
                      )}
                    </div>
                    <span className="acciones">
                      <label className="elegir">
                        <input
                          type="checkbox"
                          checked={leaving.includes(entry.entryId)}
                          aria-label={`Elegir a ${entry.fullName} para que salga con otros`}
                          onChange={(e) =>
                            setLeaving(
                              e.target.checked
                                ? [...leaving, entry.entryId]
                                : leaving.filter((id) => id !== entry.entryId),
                            )
                          }
                        />
                        Junto
                      </label>
                      <button
                        type="button"
                        className="boton chico secundario"
                        disabled={action.pending}
                        aria-label={`Registrar salida de ${entry.fullName}`}
                        onClick={() => registerExit({ entryId: entry.entryId }, entry.fullName)}
                      >
                        Registrar salida
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {events.data.length > 0 && <TodayEvents events={events.data} />}
          {bookings.data.length > 0 && <TodayBookings bookings={bookings.data} />}

          <section aria-labelledby="ultimos-titulo">
            <h2 id="ultimos-titulo">Últimos movimientos</h2>
            {list.data.movements.length === 0 ? (
              <p className="apagado">Todavía no hay movimientos en este turno.</p>
            ) : (
              <ol className="ultimos">
                {list.data.movements.map((movement) => (
                  <li key={movement.id} className={movement.voided ? 'anulado' : undefined}>
                    <time dateTime={movement.occurredAt}>{formatTime(movement.occurredAt)}</time>
                    <span className={`sentido ${movement.direction === 'entry' ? 'entro' : 'salio'}`}>
                      {movement.direction === 'entry' ? 'Entró' : 'Salió'}
                    </span>
                    <span>
                      {movement.fullName}
                      <span className="apagado">
                        {' '}
                        · UF {movement.lotCode} · {movement.guardPostName}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <Link href={`/b/${communityId}/movimientos`} className="enlace">
              Ver todos los movimientos
            </Link>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Results({
  communityId,
  result,
  searched,
  pending,
  onEntry,
  onAuthorizedEntry,
  onWorkerEntry,
  onEventGuestEntry,
  onExitEntry,
  onVehicleExit,
  onResidentExit,
  onVisit,
  group,
  onAddToGroup,
}: {
  communityId: string;
  result: LookupResult;
  searched: string;
  pending: boolean;
  onEntry: (person: LookupPerson, lot: { lotId: string; code: string } | null) => void;
  onAuthorizedEntry: (authorization: LookupAuthorization) => void;
  onWorkerEntry: (worker: LookupWorker) => void;
  onEventGuestEntry: (guest: LookupEventGuest, shownDocument: string | null) => void;
  onExitEntry: (entryId: string, who: string) => void;
  /** Salen juntos los que llegaron en un mismo vehículo. */
  onVehicleExit: (entries: { entryId: string; fullName: string }[]) => void;
  onResidentExit: (person: LookupPerson, lotId: string) => void;
  onVisit: (lot: { lotId: string; code: string } | null) => void;
  /** Grupo que se arma para entrar juntos, si hay uno. */
  group: GroupMember[] | null;
  onAddToGroup: (member: GroupMember) => void;
}) {
  const inGroup = (key: string) => group?.some((m) => m.key === key) ?? false;
  const addButton = (member: GroupMember) =>
    group && (
      <button
        type="button"
        className="boton secundario"
        disabled={inGroup(member.key)}
        aria-label={`Sumar a ${member.fullName} al grupo`}
        onClick={() => onAddToGroup(member)}
      >
        {inGroup(member.key) ? 'Ya está en el grupo' : 'Sumar al grupo'}
      </button>
    );
  // Notas de comportamiento abiertas: de una persona a la vez.
  const [notesFor, setNotesFor] = useState<string | null>(null);
  const nothing =
    result.qr === null &&
    result.blocks.length === 0 &&
    result.workers.length === 0 &&
    result.eventGuests.length === 0 &&
    result.inside.length === 0 &&
    result.persons.length === 0 &&
    result.lots.length === 0 &&
    result.authorizations.length === 0;
  return (
    <div className="resultados" aria-live="polite">
      {result.qr === 'invalid' && (
        <p className="aviso error" role="alert">
          Ese código no es una invitación de SurPass o está dañado. Pedile al invitado que abra de nuevo su enlace, o
          buscalo por nombre.
        </p>
      )}
      {result.qr === 'other_community' && (
        <p className="aviso error" role="alert">
          Ese código es de una invitación para otro barrio. Acá no sirve.
        </p>
      )}
      {result.blocks.map((block) => (
        <article key={block.id} className="resultado bloqueado" aria-label={`${block.fullName} tiene prohibido el ingreso`}>
          <div>
            <p className="etiqueta roja">No puede entrar</p>
            <h3>{block.fullName}</h3>
            <p>
              {[
                block.documentNumber && `DNI ${formatDocument(block.documentNumber)}`,
                block.plate && `patente ${block.plate}`,
                block.validUntil ? `bloqueado hasta el ${formatDate(block.validUntil)}` : 'bloqueado sin fecha de fin',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <p>
              <strong>Motivo:</strong> {block.reason}
            </p>
            <p className="apagado">No registres el ingreso. Si insiste, avisale al jefe de seguridad.</p>
          </div>
        </article>
      ))}

      {nothing && (
        <p className="apagado">
          No hay nadie en el padrón ni adentro que coincida con <strong>{searched.slice(0, 40)}</strong>.
        </p>
      )}

      {vehicleGroups(result.inside).map((group) => (
        <article
          key={group.plate}
          className="resultado adentro-ahora"
          aria-label={`Vehículo ${group.plate}: ${group.entries.length} adentro`}
        >
          <div>
            <h3>
              <span className="patente">{group.plate}</span> {group.entries.length} adentro
            </h3>
            <p className="apagado">Llegaron juntos: {group.entries.map((e) => e.fullName).join(', ')}.</p>
          </div>
          <button
            type="button"
            className="boton"
            disabled={pending}
            onClick={() => onVehicleExit(group.entries)}
          >
            Salen los {group.entries.length} del vehículo
          </button>
        </article>
      ))}

      {result.inside.map((entry) => (
        <article key={entry.entryId} className="resultado adentro-ahora">
          <div>
            <h3>{entry.fullName}</h3>
            <p>
              {entry.documentNumber && <>DNI {formatDocument(entry.documentNumber)} · </>}
              {CATEGORY_LABEL[entry.category]} · adentro desde las {formatTime(entry.since)} · UF {entry.lotCode}
            </p>
            {entry.plate && <span className="patente">{entry.plate}</span>}
            {entry.ridesWithPlate && (
              <span className="apagado">
                Llegó en el vehículo <span className="patente">{entry.ridesWithPlate}</span>
              </span>
            )}
          </div>
          <button
            type="button"
            className="boton"
            disabled={pending}
            aria-label={`Registrar salida de ${entry.fullName}`}
            onClick={() => onExitEntry(entry.entryId, entry.fullName)}
          >
            Registrar salida
          </button>
        </article>
      ))}

      {result.authorizations.map((authorization) => {
        const valid = authorization.state === 'valid';
        return (
          <article key={authorization.authorizationId} className={`resultado ${valid ? 'autorizado' : 'a-consultar'}`}>
            <div>
              <h3>{authorization.guestName}</h3>
              <p>
                {authorization.guestDocument && <>DNI {formatDocument(authorization.guestDocument)} · </>}
                {AUTHORIZATION_CATEGORY_LABEL[authorization.category]} con invitación de {authorization.invitedBy} · UF{' '}
                {authorization.lotCode}
              </p>
              <p>{describeValidity(authorization)}</p>
              {!valid && <p className="etiqueta roja">{AUTHORIZATION_STATE_LABEL[authorization.state]}: no sirve para entrar ahora</p>}
              {authorization.inside && (
                <p className="etiqueta dorada">Figura adentro desde las {formatTime(authorization.inside.since)}</p>
              )}
              {authorization.plate && <span className="patente">{authorization.plate}</span>}
            </div>
            {valid && (
              <button
                type="button"
                className="boton dorado"
                aria-label={`Registrar ingreso de ${authorization.guestName} con su invitación`}
                onClick={() => onAuthorizedEntry(authorization)}
              >
                Registrar ingreso
              </button>
            )}
            {valid &&
              addButton({
                key: `a:${authorization.authorizationId}`,
                fullName: authorization.guestName,
                lotCode: authorization.lotCode,
                entry: {
                  visitor: { fullName: authorization.guestName, documentNumber: authorization.guestDocument },
                  lotId: authorization.lotId,
                  authorizationId: authorization.authorizationId,
                },
              })}
          </article>
        );
      })}

      {result.workers.map((worker) => {
        const valid = worker.state === 'valid';
        return (
          <article key={worker.workerId} className={`resultado ${valid ? 'autorizado' : 'a-consultar'}`}>
            <div>
              <h3>{worker.fullName}</h3>
              <p>
                DNI {formatDocument(worker.documentNumber)} · obra de la UF {worker.lotCode}: {worker.description} (
                {worker.contractor})
              </p>
              <p>
                {weekdaysText(worker.weekdays)}, de {worker.timeFrom} a {worker.timeUntil} · seguro hasta el{' '}
                {formatDate(worker.insuranceUntil)}
              </p>
              {!valid && <p className="etiqueta roja">{WORKER_STATE_LABEL[worker.state]}: hoy no puede entrar</p>}
            </div>
            {valid && (
              <button
                type="button"
                className="boton dorado"
                disabled={pending}
                aria-label={`Registrar ingreso de ${worker.fullName} a la obra`}
                onClick={() => onWorkerEntry(worker)}
              >
                Registrar ingreso
              </button>
            )}
            {valid &&
              addButton({
                key: `w:${worker.workerId}`,
                fullName: worker.fullName,
                lotCode: worker.lotCode,
                entry: {
                  visitor: { fullName: worker.fullName, documentNumber: worker.documentNumber },
                  lotId: worker.lotId,
                  workerId: worker.workerId,
                },
              })}
          </article>
        );
      })}

      {result.eventGuests.map((guest) => (
        <EventGuestCard
          key={guest.guestId}
          guest={guest}
          scannedDocument={result.scan?.documentNumber ?? null}
          pending={pending}
          onEntry={onEventGuestEntry}
        />
      ))}

      {result.persons.map((person) => {
        const current = person.links.filter((l) => l.current);
        const residentLink = person.links.find((l) => l.resident);
        return (
          <article key={person.personId} className={`resultado ${current.length > 0 ? 'autorizado' : 'a-consultar'}`}>
            <div>
              <h3>{person.fullName}</h3>
              <p>
                {person.documentNumber && <>DNI {formatDocument(person.documentNumber)} · </>}
                {person.links.length === 0
                  ? 'Sin UF asociada'
                  : person.links
                      .map((l) => `${KIND_LABEL[l.kind]} de la UF ${l.lotCode}${l.current ? '' : ' (vencido)'}`)
                      .join(' · ')}
              </p>
              {person.inside && (
                <p className="etiqueta dorada">
                  Figura adentro desde las {formatTime(person.inside.since)}, UF {person.inside.lotCode}
                </p>
              )}
              {insuranceLabel(person, current, result.insuranceRequired === true)}
              <ThirdPartySummary person={person} />
            </div>
            <div className="acciones">
              <button
                type="button"
                className="boton dorado"
                aria-label={`Registrar ingreso de ${person.fullName}`}
                onClick={() => onEntry(person, null)}
              >
                Registrar ingreso
              </button>
              {residentLink && (
                <button
                  type="button"
                  className="boton secundario"
                  disabled={pending}
                  aria-label={`Registrar salida de ${person.fullName}`}
                  onClick={() => onResidentExit(person, residentLink.lotId)}
                >
                  Registrar salida
                </button>
              )}
              {current[0] &&
                addButton({
                  key: `p:${person.personId}`,
                  fullName: person.fullName,
                  lotCode: current[0].lotCode,
                  entry: { personId: person.personId, lotId: current[0].lotId },
                })}
              {!residentLink && (
                <button
                  type="button"
                  className="boton secundario"
                  aria-expanded={notesFor === person.personId}
                  aria-label={`Comportamiento de ${person.fullName}`}
                  onClick={() => setNotesFor(notesFor === person.personId ? null : person.personId)}
                >
                  Comportamiento
                </button>
              )}
            </div>
            {notesFor === person.personId && (
              <div className="fila-entera">
                <BehaviorNotes communityId={communityId} personId={person.personId} who={person.fullName} />
              </div>
            )}
          </article>
        );
      })}

      {result.lots.map((lot) => (
        <article key={lot.lotId} className="resultado a-consultar">
          <div>
            <h3>UF {lot.code}</h3>
            {lot.block && <p>{lot.block}</p>}
          </div>
          <button type="button" className="boton secundario" onClick={() => onVisit({ lotId: lot.lotId, code: lot.code })}>
            Cargar visita para la UF {lot.code}
          </button>
        </article>
      ))}

      <div className="resultado suelto">
        <p>¿No está en el padrón?</p>
        <button type="button" className="boton secundario" onClick={() => onVisit(null)}>
          Cargar visita sin aviso
        </button>
      </div>
    </div>
  );
}

/** Invitado de un evento del día: verde si puede entrar; si no, el motivo. */
function EventGuestCard({
  guest,
  scannedDocument,
  pending,
  onEntry,
}: {
  guest: LookupEventGuest;
  scannedDocument: string | null;
  pending: boolean;
  onEntry: (guest: LookupEventGuest, shownDocument: string | null) => void;
}) {
  const [shown, setShown] = useState(scannedDocument ?? '');
  const valid = guest.state === 'valid';
  return (
    <article
      className={`resultado ${valid ? 'autorizado' : 'a-consultar'}`}
      aria-label={`${guest.fullName}, invitado a ${guest.title}`}
    >
      <div>
        <h3>{guest.fullName}</h3>
        <p>
          {guest.documentNumber ? <>DNI {formatDocument(guest.documentNumber)} · </> : null}
          en la lista de {guest.title} · {guest.place ? `${guest.place} (UF ${guest.lotCode})` : `UF ${guest.lotCode}`} · de {guest.timeFrom} a {guest.timeUntil}, armado por{' '}
          {guest.createdByName}
        </p>
        {guest.notes && (
          <p>
            <strong>Indicaciones:</strong> {guest.notes}
          </p>
        )}
        {!valid && <p className="etiqueta roja">{EVENT_GUEST_STATE_LABEL[guest.state]}: ahora no puede entrar</p>}
        {valid && !guest.documentNumber && (
          <label className="campo angosto">
            DNI que muestra (opcional)
            <input
              value={shown}
              onChange={(e) => setShown(e.target.value)}
              inputMode="numeric"
              maxLength={20}
              aria-label={`DNI que muestra ${guest.fullName}`}
            />
          </label>
        )}
      </div>
      {valid && (
        <button
          type="button"
          className="boton dorado"
          disabled={pending}
          aria-label={`Registrar ingreso de ${guest.fullName} al evento`}
          onClick={() => onEntry(guest, shown.trim() || null)}
        >
          Registrar ingreso
        </button>
      )}
    </article>
  );
}

/** Los eventos del día con su lista, para saber a quién se espera y quién ya llegó. */
function TodayEvents({ events }: { events: CommunityEvent[] }) {
  return (
    <section aria-labelledby="eventos-titulo">
      <h2 id="eventos-titulo">
        Eventos de hoy <span className="cuenta">{events.length}</span>
      </h2>
      <ul className="eventos-hoy">
        {events.map((event) => {
          const arrived = event.guests.filter((g) => g.arrivedAt !== null).length;
          return (
            <li key={event.id}>
              <details>
                <summary>
                  <strong>{event.title}</strong>
                  <span className="apagado">
                    {event.place ? `${event.place} (UF ${event.lotCode})` : `UF ${event.lotCode}`} · de {event.timeFrom} a{' '}
                    {event.timeUntil} · llegaron {arrived} de{' '}
                    {event.guests.length}
                  </span>
                  {event.state === 'upcoming' && <span className="etiqueta dorada">Todavía no se entra</span>}
                  {!event.hostCurrent && <span className="etiqueta roja">Quien lo armó ya no es residente</span>}
                </summary>
                {event.notes && <p className="apagado">{event.notes}</p>}
                <ul aria-label={`Lista de ${event.title}`}>
                  {event.guests.map((guest) => (
                    <li key={guest.id} className={guest.arrivedAt ? 'llego' : undefined}>
                      {guest.fullName}
                      {guest.documentNumber && (
                        <span className="apagado"> · {formatDocument(guest.documentNumber)}</span>
                      )}
                      <span className="apagado">
                        {' '}
                        · {guest.arrivedAt ? `llegó a las ${formatTime(guest.arrivedAt)}` : 'no llegó'}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Lo que pasó al subir lo anotado sin conexión: lo marcado para revisar y lo que no se pudo subir. */
function SyncNotice({ report, onClose }: { report: SyncReport; onClose: () => void }) {
  return (
    <section className={`aviso con-cierre ${report.rejected.length > 0 || report.error ? 'error' : 'exito'}`} role="status">
      <div>
        {report.recorded > 0 && (
          <p>
            {report.recorded === 1
              ? 'Se subió 1 registro anotado sin conexión.'
              : `Se subieron ${report.recorded} registros anotados sin conexión.`}
          </p>
        )}
        {report.flagged.length > 0 && (
          <>
            <p>Quedaron marcados para que los revise el supervisor:</p>
            <ul>
              {report.flagged.map((note, i) => (
                <li key={i}>
                  <strong>{note.fullName}</strong>: {note.message}
                </li>
              ))}
            </ul>
          </>
        )}
        {report.rejected.length > 0 && (
          <>
            <p>No se pudieron subir (registralos a mano con el supervisor):</p>
            <ul>
              {report.rejected.map((note, i) => (
                <li key={i}>
                  <strong>{note.fullName}</strong>: {note.message}
                </li>
              ))}
            </ul>
          </>
        )}
        {report.error && <p>No se pudo subir lo anotado sin conexión: {report.error}</p>}
      </div>
      <button type="button" className="enlace-boton" onClick={onClose}>
        Entendido
      </button>
    </section>
  );
}

/**
 * Lo que la guardia tiene que ver de un tercero al llegar: tarea y empresa, el semáforo de su
 * última nota y los papeles que tiene cargados o vencidos.
 */
function ThirdPartySummary({ person }: { person: LookupPerson }) {
  const today = dayOf(new Date());
  const papers = person.papers;
  const items: React.ReactNode[] = [];
  if (person.trade || person.company) {
    items.push(
      <span key="tarea" className="etiqueta">
        {[person.trade && TRADE_LABEL[person.trade], person.company].filter(Boolean).join(' · ')}
      </span>,
    );
  }
  if (person.behavior) {
    items.push(
      <span key="semaforo" className={`etiqueta ${RATING_TAG[person.behavior.rating]}`} title={person.behavior.note}>
        Comportamiento: {RATING_LABEL[person.behavior.rating]}
      </span>,
    );
  }
  if (papers?.backgroundCheckOn) {
    items.push(
      <span key="antecedentes" className="etiqueta">
        Antecedentes del {formatDate(papers.backgroundCheckOn)}
      </span>,
    );
  }
  for (const [key, until, label, expired] of [
    ['licencia', papers?.driverLicenseUntil, 'Licencia', 'vencida'],
    ['monotributo', papers?.monotributoUntil, 'Monotributo', 'vencido'],
  ] as const) {
    if (!until) continue;
    items.push(
      <span key={key} className={`etiqueta ${until < today ? 'roja' : 'verde'}`}>
        {label} {until < today ? expired : 'hasta'} el {formatDate(until)}
      </span>,
    );
  }
  if (items.length === 0) return null;
  return (
    <>
      <p className="ficha-tercero">{items}</p>
      {person.behavior && person.behavior.rating !== 'good' && (
        <p className="apagado">
          «{person.behavior.note}» ({person.behavior.authorName}, {formatDayTime(person.behavior.at)})
        </p>
      )}
    </>
  );
}
