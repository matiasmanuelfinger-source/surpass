'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { ConfirmButton, CopyableLink, ErrorNote, HourInput } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  AUTHORIZATION_CATEGORY_LABEL,
  AUTHORIZATION_STATE_LABEL,
  byWhenItApplies,
  dayOf,
  describeValidity,
  formatDate,
  formatTime,
  weekdaysText,
} from '@/lib/labels';
import { useLive } from '@/lib/live';
import type { Authorization, AuthorizationCategory, AuthorizationKind, PortalLot, PortalRules } from '@/lib/types';

const KIND_OPTIONS: { kind: AuthorizationKind; label: string; hint: string }[] = [
  { kind: 'single', label: 'Un día', hint: 'Vale para un solo ingreso ese día.' },
  { kind: 'range', label: 'Varios días', hint: 'Puede entrar y salir las veces que haga falta entre las dos fechas.' },
  { kind: 'permanent', label: 'Permanente', hint: 'Para quien viene siempre, en ciertos días y horarios.' },
];

const LIVE: Authorization['state'][] = ['valid', 'upcoming', 'out_of_schedule'];
const ENDED_SHOWN = 20;

/** Datos con los que arranca el formulario al repetir una invitación. */
type Preset = Pick<Authorization, 'kind' | 'category' | 'guestName' | 'guestDocument' | 'plate' | 'companions' | 'notes' | 'weekdays' | 'timeFrom' | 'timeUntil'>;

export function InvitationsView({
  communityId,
  communityName,
  lots,
  lot,
  rules,
  path,
  initial,
}: {
  communityId: string;
  communityName: string;
  lots: PortalLot[];
  lot: PortalLot;
  rules: PortalRules;
  path: string;
  initial: Authorization[];
}) {
  const { data, stale, refresh } = useLive<Authorization[]>(path, initial, 10_000);
  const [shared, setShared] = useState<{ authorization: Authorization; fresh: boolean } | null>(null);
  const [preset, setPreset] = useState<{ key: number; values: Preset | null }>({ key: 0, values: null });
  const [notice, setNotice] = useState<string | null>(null);
  const revoking = useSubmit();

  const live = byWhenItApplies(data.filter((a) => LIVE.includes(a.state)));
  const ended = data.filter((a) => !LIVE.includes(a.state)).slice(0, ENDED_SHOWN);

  function revoke(authorization: Authorization) {
    setNotice(null);
    void revoking.run(async () => {
      await api('POST', `/communities/${communityId}/authorizations/${authorization.id}/revoke`);
      if (shared?.authorization.id === authorization.id) setShared(null);
      setNotice(`Anulaste la invitación de ${authorization.guestName}. Su código ya no sirve.`);
      await refresh();
    });
  }

  function repeat(authorization: Authorization) {
    setShared(null);
    setNotice(null);
    setPreset((current) => ({ key: current.key + 1, values: authorization }));
    document.getElementById('nueva-invitacion')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Invitaciones</h1>
          <p>
            UF {lot.code}
            {lot.block ? `, ${lot.block}` : ''}. Quien invites entra mostrando su código, sin que la guardia te llame.
          </p>
        </div>
      </div>

      {lots.length > 1 && (
        <nav className="pestanas" aria-label="Tus UF">
          {lots.map((option) => (
            <Link key={option.lotId} href={`?lote=${option.lotId}`} aria-current={option.lotId === lot.lotId ? 'page' : undefined}>
              UF {option.code}
            </Link>
          ))}
        </nav>
      )}

      {shared ? (
        <SharePanel
          authorization={shared.authorization}
          fresh={shared.fresh}
          communityName={communityName}
          onClose={() => setShared(null)}
        />
      ) : (
        <InvitationForm
          key={preset.key}
          communityId={communityId}
          lot={lot}
          rules={rules}
          preset={preset.values}
          onCreated={(authorization) => {
            setNotice(null);
            setShared({ authorization, fresh: true });
            setPreset((current) => ({ key: current.key + 1, values: null }));
            void refresh();
          }}
        />
      )}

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
      <ErrorNote message={revoking.error} />

      <section className="seccion" aria-labelledby="vigentes-titulo">
        <h2 id="vigentes-titulo">Vigentes y próximas</h2>
        {live.length === 0 ? (
          <div className="vacio">
            <strong>No hay invitaciones vigentes para la UF {lot.code}</strong>
            Creá una con el formulario de arriba y compartí el enlace con tu invitado.
          </div>
        ) : (
          <ul className="invitaciones">
            {live.map((authorization) => (
              <li key={authorization.id}>
                <Summary authorization={authorization} />
                <div className="acciones">
                  <button
                    type="button"
                    className="boton chico secundario"
                    aria-label={`Compartir la invitación de ${authorization.guestName}`}
                    onClick={() => {
                      setNotice(null);
                      setShared({ authorization, fresh: false });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  >
                    Compartir
                  </button>
                  {authorization.canRevoke && (
                    <ConfirmButton
                      label="Anular"
                      confirmLabel={`Sí, anular la de ${authorization.guestName}`}
                      disabled={revoking.pending}
                      onConfirm={() => revoke(authorization)}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {ended.length > 0 && (
        <section className="seccion" aria-labelledby="terminadas-titulo">
          <h2 id="terminadas-titulo">Terminadas</h2>
          <ul className="invitaciones terminadas">
            {ended.map((authorization) => (
              <li key={authorization.id}>
                <Summary authorization={authorization} />
                <div className="acciones">
                  <button
                    type="button"
                    className="boton chico secundario"
                    aria-label={`Repetir la invitación de ${authorization.guestName}`}
                    onClick={() => repeat(authorization)}
                  >
                    Repetir
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Una invitación en la lista: quién, cuándo vale y qué pasó con ella. */
function Summary({ authorization: a }: { authorization: Authorization }) {
  const today = dayOf(new Date());
  const entered =
    a.lastEntryAt === null
      ? null
      : dayOf(a.lastEntryAt) === today
        ? `Entró hoy a las ${formatTime(a.lastEntryAt)}`
        : `Entró el ${formatDate(dayOf(a.lastEntryAt))} a las ${formatTime(a.lastEntryAt)}`;
  return (
    <div className="invitacion">
      <strong>{a.guestName}</strong>
      <span>
        {describeValidity(a)} · {AUTHORIZATION_CATEGORY_LABEL[a.category]}
        {a.companions > 0 ? ` · con ${a.companions} ${a.companions === 1 ? 'acompañante' : 'acompañantes'}` : ''}
      </span>
      <span className="invitacion-estado">
        {a.state !== 'valid' && (
          <span className={`etiqueta ${a.state === 'revoked' || a.state === 'expired' ? 'roja' : 'dorada'}`}>
            {AUTHORIZATION_STATE_LABEL[a.state]}
          </span>
        )}
        {a.insideSince ? (
          <span className="etiqueta verde">Está adentro desde las {formatTime(a.insideSince)}</span>
        ) : entered ? (
          <span className="apagado">{entered}</span>
        ) : (
          LIVE.includes(a.state) && <span className="apagado">Todavía no entró</span>
        )}
        {!a.guestReady && a.channel === 'portal' && LIVE.includes(a.state) && <span className="apagado">Falta que complete sus datos</span>}
      </span>
      {a.revokeReason && <span className="apagado">La anuló la administración: {a.revokeReason}</span>}
      <span className="apagado">
        {a.channel === 'guard_phone'
          ? `La cargó la guardia porque ${a.createdByName} avisó por teléfono`
          : a.channel === 'guard_companion'
            ? `La generó la guardia para un acompañante de una invitación de ${a.createdByName}`
            : `Invitó ${a.createdByName}`}
      </span>
    </div>
  );
}

/** Enlace de la invitación, listo para mandar. */
function SharePanel({
  authorization,
  fresh,
  communityName,
  onClose,
}: {
  authorization: Authorization;
  fresh: boolean;
  communityName: string;
  onClose: () => void;
}) {
  // La dirección del panel se conoce recién en el navegador.
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const url = `${origin}/i/${authorization.link}`;
  const validity = describeValidity(authorization);
  const when = `Vale ${validity[0].toLowerCase()}${validity.slice(1)}`;
  const message =
    `Hola ${authorization.guestName}, te invito a ${communityName}, UF ${authorization.lotCode}. ` +
    `${when}. Abrí este enlace, completá tus datos y vas a recibir el código para mostrar en la entrada: ${url}`;

  return (
    <section className="compartir" aria-labelledby="compartir-titulo" aria-live="polite">
      <h2 id="compartir-titulo">
        {fresh ? `Invitación creada para ${authorization.guestName}` : `Invitación de ${authorization.guestName}`}
      </h2>
      <p>
        Mandale este enlace. Ahí completa sus datos y recibe el código que muestra en la entrada. {when}.
      </p>
      {origin !== '' && (
        <CopyableLink url={url}>
          <a className="boton dorado" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">
            Enviar por WhatsApp
          </a>
        </CopyableLink>
      )}
      <div>
        <button type="button" className="boton chico secundario" onClick={onClose}>
          {fresh ? 'Crear otra invitación' : 'Cerrar'}
        </button>
      </div>
    </section>
  );
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

function InvitationForm({
  communityId,
  lot,
  rules,
  preset,
  onCreated,
}: {
  communityId: string;
  lot: PortalLot;
  rules: PortalRules;
  preset: Preset | null;
  onCreated: (authorization: Authorization) => void;
}) {
  const id = useId();
  const { pending, error, run } = useSubmit();
  const kinds = KIND_OPTIONS.filter((option) => option.kind !== 'permanent' || lot.canAuthorizePermanent);
  const startKind = preset && kinds.some((option) => option.kind === preset.kind) ? preset.kind : 'single';
  const [kind, setKind] = useState<AuthorizationKind>(startKind);
  const [category, setCategory] = useState<AuthorizationCategory>(
    preset && rules.categories[startKind].includes(preset.category) ? preset.category : rules.categories[startKind][0],
  );
  const [days, setDays] = useState<number[]>(preset?.weekdays ?? [1, 2, 3, 4, 5]);
  const hasDetails = Boolean(preset && (preset.guestDocument || preset.plate || preset.companions > 0 || preset.notes));

  function chooseKind(next: AuthorizationKind) {
    setKind(next);
    if (!rules.categories[next].includes(category)) setCategory(rules.categories[next][0]);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const hourly = kind === 'single' && (category === 'delivery' || category === 'service');
    const dates =
      kind === 'single'
        ? {
            date: text('date'),
            ...(hourly
              ? {
                  timeFrom: text('arrivalFrom') || null,
                  timeUntil: text('arrivalUntil') || null,
                  stayMinutes: text('stayMinutes') ? Number(text('stayMinutes')) : null,
                }
              : {}),
          }
        : kind === 'range'
          ? { validFrom: text('validFrom'), validUntil: text('validUntil') }
          : { weekdays: days, timeFrom: text('timeFrom'), timeUntil: text('timeUntil'), validUntil: text('permanentUntil') };
    void run(async () => {
      const created = await api<Authorization>('POST', `/communities/${communityId}/lots/${lot.lotId}/authorizations`, {
        kind,
        category,
        guestName: text('guestName'),
        guestDocument: text('guestDocument'),
        plate: text('plate'),
        companions: Number(text('companions')) || 0,
        notes: text('notes'),
        ...dates,
      });
      onCreated(created);
    });
  }

  return (
    <form id="nueva-invitacion" className="invitar" onSubmit={submit} aria-labelledby={`${id}-titulo`}>
      <h2 id={`${id}-titulo`}>Nueva invitación</h2>

      <div className="campo">
        <label htmlFor={`${id}-nombre`}>A quién invitás</label>
        <input id={`${id}-nombre`} name="guestName" defaultValue={preset?.guestName ?? ''} required maxLength={120} placeholder="Nombre y apellido" />
      </div>

      <fieldset className="opciones">
        <legend>Por cuánto tiempo</legend>
        {kinds.map((option) => (
          <label key={option.kind}>
            <input type="radio" name={`${id}-tipo`} checked={kind === option.kind} onChange={() => chooseKind(option.kind)} />
            {option.label}
          </label>
        ))}
        <small>{KIND_OPTIONS.find((option) => option.kind === kind)?.hint}</small>
      </fieldset>

      {kind === 'single' && (
        <div className="campo angosto">
          <label htmlFor={`${id}-dia`}>Día</label>
          <input id={`${id}-dia`} name="date" type="date" defaultValue={rules.today} min={rules.today} required />
        </div>
      )}

      {kind === 'range' && (
        <div className="ficha-fila">
          <div className="campo angosto">
            <label htmlFor={`${id}-desde`}>Desde</label>
            <input id={`${id}-desde`} name="validFrom" type="date" defaultValue={rules.today} min={rules.today} required />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-hasta`}>Hasta</label>
            <input id={`${id}-hasta`} name="validUntil" type="date" min={rules.today} required aria-describedby={`${id}-hasta-ayuda`} />
            <small id={`${id}-hasta-ayuda`}>Como máximo {rules.maxRangeDays} días.</small>
          </div>
        </div>
      )}

      {kind === 'permanent' && (
        <>
          <fieldset className="opciones">
            <legend>Qué días puede entrar</legend>
            {WEEKDAYS.map((day) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={days.includes(day)}
                  onChange={(e) => setDays((current) => (e.target.checked ? [...current, day] : current.filter((d) => d !== day)))}
                />
                {weekdaysText([day])}
              </label>
            ))}
          </fieldset>
          <div className="ficha-fila">
            <div className="campo angosto">
              <label htmlFor={`${id}-hora-desde`}>Desde las</label>
              <HourInput id={`${id}-hora-desde`} name="timeFrom" defaultValue={preset?.timeFrom ?? '08:00'} required />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-hora-hasta`}>Hasta las</label>
              <HourInput id={`${id}-hora-hasta`} name="timeUntil" defaultValue={preset?.timeUntil ?? '18:00'} required />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-fin`}>Vale hasta (opcional)</label>
              <input id={`${id}-fin`} name="permanentUntil" type="date" min={rules.today} />
            </div>
          </div>
        </>
      )}

      <div className="campo angosto">
        <label htmlFor={`${id}-categoria`}>Quién viene</label>
        <select id={`${id}-categoria`} value={category} onChange={(e) => setCategory(e.target.value as AuthorizationCategory)}>
          {rules.categories[kind].map((option) => (
            <option key={option} value={option}>
              {AUTHORIZATION_CATEGORY_LABEL[option]}
            </option>
          ))}
        </select>
      </div>

      {kind === 'single' && (category === 'delivery' || category === 'service') && (
        <fieldset className="opciones">
          <legend>A qué hora llega (opcional)</legend>
          <div className="ficha-fila">
            <div className="campo angosto">
              <label htmlFor={`${id}-llega-desde`}>Llega desde las</label>
              <HourInput id={`${id}-llega-desde`} name="arrivalFrom" />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-llega-hasta`}>Llega hasta las</label>
              <HourInput id={`${id}-llega-hasta`} name="arrivalUntil" />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-permanencia`}>Puede quedarse (minutos)</label>
              <input id={`${id}-permanencia`} name="stayMinutes" type="number" inputMode="numeric" min={5} max={720} />
            </div>
          </div>
          <small>Con la franja, la invitación vale media hora antes y después. Sin ella, todo el día.</small>
        </fieldset>
      )}

      <details className="mas-datos" open={hasDetails}>
        <summary>Más datos, si los tenés</summary>
        <p className="apagado">Si no los cargás, tu invitado los completa cuando abre el enlace.</p>
        <div className="ficha-fila">
          <div className="campo angosto">
            <label htmlFor={`${id}-documento`}>Documento</label>
            <input id={`${id}-documento`} name="guestDocument" defaultValue={preset?.guestDocument ?? ''} inputMode="numeric" maxLength={20} />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-patente`}>Patente</label>
            <input id={`${id}-patente`} name="plate" defaultValue={preset?.plate ?? ''} maxLength={12} autoCapitalize="characters" />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-acompanantes`}>Acompañantes</label>
            <input id={`${id}-acompanantes`} name="companions" type="number" min={0} max={50} defaultValue={preset?.companions ?? 0} />
          </div>
        </div>
        <div className="campo">
          <label htmlFor={`${id}-nota`}>Nota para la guardia</label>
          <input id={`${id}-nota`} name="notes" defaultValue={preset?.notes ?? ''} maxLength={300} />
        </div>
      </details>

      <ErrorNote message={error} />
      <div>
        <button className="boton dorado grande" disabled={pending || (kind === 'permanent' && days.length === 0)}>
          {pending ? 'Creando…' : 'Crear invitación'}
        </button>
      </div>
    </form>
  );
}
