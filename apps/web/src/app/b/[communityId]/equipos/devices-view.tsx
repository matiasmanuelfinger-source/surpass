'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  DEVICE_BRAND_LABEL,
  DEVICE_KIND_LABEL,
  DEVICE_VALUE_LABEL,
  READ_DECISION_LABEL,
  READ_DECISION_TAG,
  RELAY_MODELS,
  agentStatus,
  deviceSummary,
  formatDayTime,
} from '@/lib/labels';
import type {
  Device,
  DeviceBrand,
  DeviceConnection,
  DeviceKind,
  DeviceType,
  FaceState,
  FaceStatus,
  FaceSummary,
  ReadResult,
  VehicleTag,
} from '@/lib/types';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

/** Lo que se manda de la conexión. La clave del aparato va solo si se escribió una. */
function connectionOf(data: FormData, keepPassword: boolean) {
  const port = text(data, 'port');
  const password = String(data.get('password') ?? '');
  const removePassword = data.get('removePassword') === 'on';
  return {
    host: text(data, 'host') || null,
    port: port ? Number(port) : null,
    username: text(data, 'username') || null,
    model: text(data, 'model') || null,
    serialNumber: text(data, 'serialNumber') || null,
    ...(removePassword ? { password: '' } : password || !keepPassword ? { password: password || null } : {}),
  };
}

/** Campos de la conexión del equipo: dónde está en la red del barrio y cómo se entra. */
function ConnectionFields({ connection, relay = false }: { connection?: DeviceConnection; relay?: boolean }) {
  const id = useId();
  return (
    <>
      <div className="ficha-fila">
        <div className="campo">
          <label htmlFor={`${id}-host`}>IP o nombre en la red</label>
          <input
            id={`${id}-host`}
            name="host"
            maxLength={253}
            defaultValue={connection?.host ?? ''}
            placeholder="192.168.1.50"
            inputMode="url"
            autoComplete="off"
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${id}-port`}>Puerto</label>
          <input
            id={`${id}-port`}
            name="port"
            type="number"
            min={1}
            max={65535}
            defaultValue={connection?.port ?? ''}
            placeholder="80"
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${id}-usuario`}>Usuario del equipo</label>
          <input
            id={`${id}-usuario`}
            name="username"
            maxLength={64}
            defaultValue={connection?.username ?? ''}
            autoComplete="off"
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${id}-clave`}>Clave del equipo</label>
          <input
            id={`${id}-clave`}
            name="password"
            type="password"
            maxLength={128}
            autoComplete="new-password"
            placeholder={connection?.hasPassword ? 'Sin cambios' : ''}
          />
        </div>
      </div>
      <div className="ficha-fila">
        {relay ? (
          connection?.model && <input type="hidden" name="model" value={connection.model} />
        ) : (
        <div className="campo">
          <label htmlFor={`${id}-modelo`}>Modelo</label>
          <input
            id={`${id}-modelo`}
            name="model"
            maxLength={80}
            defaultValue={connection?.model ?? ''}
            placeholder="DS-K1T671M"
          />
        </div>
        )}
        <div className="campo">
          <label htmlFor={`${id}-serie`}>Número de serie</label>
          <input id={`${id}-serie`} name="serialNumber" maxLength={80} defaultValue={connection?.serialNumber ?? ''} />
        </div>
      </div>
      {connection?.hasPassword && (
        <label className="casilla">
          <input type="checkbox" name="removePassword" /> Borrar la clave guardada
        </label>
      )}
    </>
  );
}

function connectionText(c: DeviceConnection) {
  if (!c.host && !c.username && !c.model && !c.serialNumber) return 'Sin datos de conexión.';
  return [
    c.host && `${c.host}${c.port ? `:${c.port}` : ''}`,
    c.username && `usuario ${c.username}`,
    c.hasPassword ? 'clave guardada' : 'sin clave',
    c.model && `modelo ${c.model}`,
    c.serialNumber && `serie ${c.serialNumber}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Equipos del acceso: soporte los da de alta en cada puesto con sus datos de conexión, le pasa la
 * clave al agente del barrio y prueba cada equipo con el simulador. La administración los ve y
 * asigna los TAG; el jefe de seguridad los ve.
 */
export function DevicesView({
  communityId,
  devices,
  tags,
  posts,
  sectors,
  canManage,
  canTags,
}: {
  communityId: string;
  devices: Device[];
  tags: VehicleTag[];
  posts: { id: string; label: string }[];
  sectors: { id: string; label: string }[];
  canManage: boolean;
  canTags: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const form = useSubmit();
  const tagForm = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<{ name: string; key: string } | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [kind, setKind] = useState<DeviceType>('plate_camera');
  const [relayModel, setRelayModel] = useState<(typeof RELAY_MODELS)[number]>(RELAY_MODELS[0]);
  const active = devices.filter((d) => !d.retiredAt);
  const relays = active.filter((d) => d.kind === 'barrier_relay');
  const retired = devices.filter((d) => d.retiredAt);

  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void form.run(async () => {
      setNotice(null);
      const made = await api<Device>('POST', `${base}/devices`, {
        // Va en un puesto del acceso o en un sector: el valor dice cuál («post:…» o «sector:…»).
        ...(text(data, 'place').startsWith('sector:')
          ? { sectorId: text(data, 'place').slice('sector:'.length) }
          : { guardPostId: text(data, 'place').slice('post:'.length) }),
        name: text(data, 'name'),
        brand: text(data, 'brand'),
        kind: text(data, 'kind'),
        ...connectionOf(data, false),
        ...(kind === 'barrier_relay'
          ? {
              model: relayModel.model,
              channelNames: Array.from({ length: relayModel.channels }, (_, i) => text(data, `channel${i + 1}`)),
            }
          : { direction: text(data, 'direction') }),
      });
      setNewKey({ name: made.name, key: made.key ?? '' });
      setFormKey((k) => k + 1);
      setKind('plate_camera');
      router.refresh();
    });
  }

  function addTag(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const form = event.currentTarget;
    void tagForm.run(async () => {
      const tag = await api<VehicleTag>('POST', `${base}/vehicle-tags`, {
        plate: text(data, 'plate'),
        tagNumber: text(data, 'tagNumber'),
      });
      setNotice(`TAG ${tag.tagNumber} asignado a la patente ${tag.plate}.`);
      form.reset();
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Equipos</h1>
          <p>Cámaras de patentes, terminales faciales, lectores de TAG y relés de barrera de cada puesto.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>
              Abren la barrera solos a residentes, invitados con su patente y personal de obra en regla, siempre que
              haya un guardia de turno en ese puesto. Lo demás lo decide el guardia. Los equipos de un sector (gimnasio,
              sauna, SUM) abren solos según las reglas del sector, sin guardia.
            </p>
            <p>
              Si la barrera no tiene red, un relé Shelly (Pro 1, Pro 2 o Pro 3) se cablea a su pulsador, un canal por
              barrera. En cada cámara, facial o lector se elige qué canal abre su barrera; sin relé, la abre el propio
              equipo.
            </p>
            <p>
              El agente del barrio es el programa que corre en la PC del acceso y habla con cada equipo. Cada equipo dice
              si el agente está conectado; si no lo está, no abre solo y el guardia lo ve en su puesto.
            </p>
          </details>
          {!canManage && <p>Los da de alta y los configura soporte de SurPass. Para sumar o cambiar uno, pedíselo.</p>}
        </div>
      </div>

      {newKey && (
        <section className="aviso nota con-cierre" role="status" aria-label="Clave del equipo">
          <div>
            <p>
              Clave de <strong>{newKey.name}</strong> para el agente del barrio. Copiala ahora: no se vuelve a mostrar.
            </p>
            <p>En la PC del barrio, abrí agregar-equipo (en la carpeta local de SurPass) y pegala ahí.</p>
            <code className="clave">{newKey.key}</code>
          </div>
          <button type="button" className="enlace-boton" onClick={() => setNewKey(null)}>
            Ya la copié
          </button>
        </section>
      )}
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      {canManage && (
        <NewItem label="Dar de alta un equipo" open={active.length === 0}>
          <form key={formKey} className="ficha" aria-labelledby={`${id}-alta`} onSubmit={create}>
            <h2 id={`${id}-alta`}>Dar de alta un equipo</h2>
            <div className="ficha-campos">
              <div className="ficha-fila">
                <div className="campo">
                  <label htmlFor={`${id}-nombre`}>Nombre</label>
                  <input
                    id={`${id}-nombre`}
                    name="name"
                    maxLength={80}
                    required
                    placeholder="Cámara entrada principal"
                  />
                </div>
                <div className="campo">
                  <label htmlFor={`${id}-puesto`}>Puesto o sector</label>
                  <select id={`${id}-puesto`} name="place" required defaultValue="">
                    <option value="" disabled>
                      Elegí
                    </option>
                    {posts.map((p) => (
                      <option key={p.id} value={`post:${p.id}`}>
                        {p.label}
                      </option>
                    ))}
                    {sectors.map((s) => (
                      <option key={s.id} value={`sector:${s.id}`}>
                        Sector: {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="ficha-fila">
                <div className="campo">
                  <label htmlFor={`${id}-tipo`}>Tipo</label>
                  <select
                    id={`${id}-tipo`}
                    name="kind"
                    required
                    value={kind}
                    onChange={(e) => setKind(e.target.value as DeviceType)}
                  >
                    {(Object.keys(DEVICE_KIND_LABEL) as DeviceType[]).map((k) => (
                      <option key={k} value={k}>
                        {DEVICE_KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </div>
                {kind === 'barrier_relay' ? (
                  <>
                    <input type="hidden" name="brand" value="shelly" />
                    <div className="campo">
                      <label htmlFor={`${id}-modelo-rele`}>Modelo</label>
                      <select
                        id={`${id}-modelo-rele`}
                        value={relayModel.model}
                        onChange={(e) => setRelayModel(RELAY_MODELS.find((m) => m.model === e.target.value) ?? RELAY_MODELS[0])}
                      >
                        {RELAY_MODELS.map((m) => (
                          <option key={m.model} value={m.model}>
                            {m.model} ({m.channels} {m.channels === 1 ? 'barrera' : 'barreras'})
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="campo angosto">
                      <label htmlFor={`${id}-marca`}>Marca</label>
                      <select id={`${id}-marca`} name="brand" required defaultValue="hikvision">
                        {(Object.keys(DEVICE_BRAND_LABEL) as DeviceBrand[])
                          .filter((b) => b !== 'shelly')
                          .map((b) => (
                            <option key={b} value={b}>
                              {DEVICE_BRAND_LABEL[b]}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="campo angosto">
                      <label htmlFor={`${id}-sentido`}>Sentido</label>
                      <select id={`${id}-sentido`} name="direction" required defaultValue="entry">
                        <option value="entry">Entrada</option>
                        <option value="exit">Salida</option>
                      </select>
                    </div>
                  </>
                )}
              </div>
              {kind === 'barrier_relay' && (
                <fieldset className="ficha-fila">
                  <legend>Qué barrera abre cada canal</legend>
                  {Array.from({ length: relayModel.channels }, (_, i) => (
                    <div className="campo" key={`${relayModel.model}-${i}`}>
                      <label htmlFor={`${id}-canal-${i + 1}`}>Canal {i + 1}</label>
                      <input
                        id={`${id}-canal-${i + 1}`}
                        name={`channel${i + 1}`}
                        maxLength={40}
                        required
                        placeholder={['Entrada propietarios', 'Entrada visitas', 'Salida'][i]}
                      />
                    </div>
                  ))}
                </fieldset>
              )}
              <ConnectionFields relay={kind === 'barrier_relay'} />
              <ErrorNote message={form.error} />
              <div className="acciones">
                <button type="submit" className="boton grande" disabled={form.pending || posts.length === 0}>
                  {form.pending ? 'Dando de alta…' : 'Dar de alta el equipo'}
                </button>
              </div>
              {posts.length === 0 && (
                <p className="apagado">Primero cargá un acceso con su puesto en Accesos y puestos.</p>
              )}
            </div>
          </form>
        </NewItem>
      )}

      <section className="seccion" aria-labelledby={`${id}-servicio`}>
        <h2 id={`${id}-servicio`}>En servicio ({active.length})</h2>
        {active.length === 0 ? (
          <div className="vacio">
            <strong>No hay equipos</strong>
            {canManage
              ? 'Cuando des de alta uno aparece acá, con un simulador para probarlo.'
              : 'Soporte todavía no cargó ninguno.'}
          </div>
        ) : (
          active.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              base={base}
              canManage={canManage}
              relays={relays}
              onNotice={setNotice}
              onKey={setNewKey}
            />
          ))
        )}
      </section>

      {canTags && (
        <>
          <form className="ficha" aria-labelledby={`${id}-tag`} onSubmit={addTag}>
            <h2 id={`${id}-tag`}>Asignar un TAG</h2>
            <div className="ficha-campos">
              <div className="ficha-fila">
                <div className="campo angosto">
                  <label htmlFor={`${id}-patente`}>Patente</label>
                  <input id={`${id}-patente`} name="plate" maxLength={10} required />
                </div>
                <div className="campo">
                  <label htmlFor={`${id}-numero`}>Número del TAG</label>
                  <input id={`${id}-numero`} name="tagNumber" maxLength={40} required placeholder="E2003412" />
                </div>
                <div className="campo angosto al-pie">
                  <button type="submit" className="boton" disabled={tagForm.pending}>
                    Asignar el TAG
                  </button>
                </div>
              </div>
              <small>La patente tiene que estar cargada en el padrón, en la ficha de su UF.</small>
              <ErrorNote message={tagForm.error} />
            </div>
          </form>

          <section className="seccion" aria-labelledby={`${id}-tags`}>
            <h2 id={`${id}-tags`}>TAG asignados ({tags.length})</h2>
            {tags.length === 0 ? (
              <p className="apagado">Todavía no hay TAG asignados.</p>
            ) : (
              <div className="tabla-caja">
                <table>
                  <thead>
                    <tr>
                      <th>TAG</th>
                      <th>Patente</th>
                      <th>UF</th>
                      <th>Titular del vehículo</th>
                      <th className="fin">
                        <span className="solo-lectores">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {tags.map((tag) => (
                      <TagRow key={tag.id} tag={tag} base={base} onNotice={setNotice} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {retired.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-baja`}>
          <h2 id={`${id}-baja`}>Dados de baja</h2>
          {retired.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              base={base}
              canManage={canManage}
              relays={relays}
              onNotice={setNotice}
              onKey={setNewKey}
            />
          ))}
        </section>
      )}
    </>
  );
}

function DeviceCard({
  device,
  base,
  canManage,
  relays,
  onNotice,
  onKey,
}: {
  device: Device;
  base: string;
  canManage: boolean;
  /** Los relés en servicio del barrio: se ofrecen los del mismo puesto o sector. */
  relays: Device[];
  onNotice: (text: string) => void;
  onKey: (key: { name: string; key: string }) => void;
}) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const simulator = useSubmit();
  const configure = useSubmit();
  const [result, setResult] = useState<ReadResult | null>(null);
  const [editing, setEditing] = useState(false);
  const path = `${base}/devices/${device.id}`;

  const run = (fn: () => Promise<void>, message: string) =>
    void action.run(async () => {
      await fn();
      onNotice(message);
      router.refresh();
    });

  function simulate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text(new FormData(event.currentTarget), 'value');
    void simulator.run(async () => {
      setResult(await api<ReadResult>('POST', `${path}/simulate`, { value }));
      router.refresh();
    });
  }

  function saveConnection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void configure.run(async () => {
      await api('POST', `${path}/connection`, connectionOf(data, true));
      setEditing(false);
      onNotice(`Conexión de ${device.name} guardada.`);
      router.refresh();
    });
  }

  const agent = agentStatus(device);
  return (
    <article className={`obra${device.retiredAt ? ' closed' : ''}`} aria-label={`Equipo ${device.name}`}>
      <div className="obra-cabeza">
        <div>
          <h3>{device.name}</h3>
          <p>
            {deviceSummary(device)} ·{' '}
            {device.sectorName ? `Sector ${device.sectorName}` : `${device.guardPostName}, ${device.gateName}`}
          </p>
          {device.channelNames && (
            <p>
              Barreras:{' '}
              {device.channelNames.map((name, i) => `${i + 1}. ${name}`).join(' · ')}
            </p>
          )}
          {device.kind !== 'barrier_relay' && (
            <p>
              {device.relay
                ? `Abre la barrera con ${device.relay.deviceName}, canal ${device.relay.channel} (${device.relay.channelName}).`
                : 'Abre la barrera con su propio relé.'}
            </p>
          )}
          {device.lastRead && (
            <p className="apagado">
              Última lectura: {device.lastRead.value}, {formatDayTime(device.lastRead.readAt)} (
              {READ_DECISION_LABEL[device.lastRead.decision]})
            </p>
          )}
          {device.connection && <p className="apagado">Conexión: {connectionText(device.connection)}</p>}
        </div>
        {device.retiredAt ? (
          <span className="etiqueta">Dado de baja</span>
        ) : (
          <span className={`etiqueta ${agent.online ? 'verde' : 'roja'}`}>{agent.text}</span>
        )}
      </div>

      {device.kind === 'face_terminal' && device.faces && (
        <FacePhotos device={device} path={path} canManage={canManage} />
      )}

      {canManage && editing && (
        <form className="ficha-campos" aria-label={`Conexión de ${device.name}`} onSubmit={saveConnection}>
          <ConnectionFields connection={device.connection} />
          <ErrorNote message={configure.error} />
          <div className="acciones">
            <button type="submit" className="boton" disabled={configure.pending}>
              {configure.pending ? 'Guardando…' : 'Guardar la conexión'}
            </button>
            <button type="button" className="boton secundario" onClick={() => setEditing(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {canManage && !device.retiredAt && device.kind !== 'barrier_relay' && (
        <RelayChoice device={device} path={path} relays={relays} onNotice={onNotice} />
      )}

      {canManage && !device.retiredAt && device.kind !== 'barrier_relay' && (
        <form
          className="ficha-fila obra-sumar"
          aria-label={`Simular una lectura en ${device.name}`}
          onSubmit={simulate}
        >
          <div className="campo">
            <label htmlFor={`${id}-valor`}>{DEVICE_VALUE_LABEL[device.kind as DeviceKind]}</label>
            <input id={`${id}-valor`} name="value" maxLength={64} required />
          </div>
          <div className="campo angosto al-pie">
            <button type="submit" className="boton secundario" disabled={simulator.pending}>
              Simular lectura
            </button>
          </div>
        </form>
      )}
      <ErrorNote message={simulator.error} />
      {result && (
        <p className="aviso nota" role="status">
          <span className={`etiqueta ${READ_DECISION_TAG[result.decision]}`}>
            {READ_DECISION_LABEL[result.decision]}
          </span>{' '}
          {result.fullName && (
            <strong>
              {result.fullName}
              {result.lotCode && `, UF ${result.lotCode}`}.{' '}
            </strong>
          )}
          {result.reason}
        </p>
      )}

      <ErrorNote message={action.error} />
      {canManage && (
        <div className="acciones">
          {!editing && (
            <button type="button" className="boton chico secundario" onClick={() => setEditing(true)}>
              Corregir la conexión
            </button>
          )}
          {device.retiredAt ? (
            <button
              type="button"
              className="boton chico secundario"
              disabled={action.pending}
              onClick={() => run(() => api('POST', `${path}/reactivate`), `${device.name} volvió a estar en servicio.`)}
            >
              Volver a poner en servicio
            </button>
          ) : (
            <>
              <ConfirmButton
                label="Generar una clave nueva"
                confirmLabel="Sí, la anterior deja de servir"
                disabled={action.pending}
                onConfirm={() =>
                  void action.run(async () => {
                    const made = await api<Device>('POST', `${path}/new-key`);
                    onKey({ name: made.name, key: made.key ?? '' });
                  })
                }
              />
              <ConfirmButton
                label="Dar de baja"
                confirmLabel="Sí, dar de baja"
                disabled={action.pending}
                onConfirm={() =>
                  run(() => api('POST', `${path}/retire`), `${device.name} quedó dado de baja: ya no recibe lecturas.`)
                }
              />
            </>
          )}
        </div>
      )}
    </article>
  );
}

/** Elegir qué canal de qué relé abre la barrera de un equipo: solo los relés de su mismo lugar. */
function RelayChoice({
  device,
  path,
  relays,
  onNotice,
}: {
  device: Device;
  path: string;
  relays: Device[];
  onNotice: (text: string) => void;
}) {
  const id = useId();
  const router = useRouter();
  const save = useSubmit();
  const near = relays.filter((r) => r.guardPostId === device.guardPostId && r.sectorId === device.sectorId);
  const current = device.relay ? `${device.relay.deviceId}:${device.relay.channel}` : '';
  if (near.length === 0 && !device.relay) return null;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [relayDeviceId, channel] = text(new FormData(event.currentTarget), 'relay').split(':');
    void save.run(async () => {
      const saved = await api<Device>(
        'POST',
        `${path}/relay`,
        relayDeviceId ? { relayDeviceId, relayChannel: Number(channel) } : { relayDeviceId: null },
      );
      onNotice(
        saved.relay
          ? `${device.name} abre la barrera con ${saved.relay.deviceName}, canal ${saved.relay.channel}.`
          : `${device.name} abre la barrera con su propio relé.`,
      );
      router.refresh();
    });
  }

  return (
    <form className="ficha-fila obra-sumar" aria-label={`Qué barrera abre ${device.name}`} onSubmit={submit}>
      <div className="campo">
        <label htmlFor={`${id}-rele`}>Abre la barrera con</label>
        <select id={`${id}-rele`} name="relay" defaultValue={current}>
          <option value="">Su propio relé</option>
          {near.flatMap((r) =>
            (r.channelNames ?? []).map((name, i) => (
              <option key={`${r.id}:${i + 1}`} value={`${r.id}:${i + 1}`}>
                {r.name}, canal {i + 1} ({name})
              </option>
            )),
          )}
        </select>
      </div>
      <div className="campo angosto al-pie">
        <button type="submit" className="boton secundario" disabled={save.pending}>
          Guardar la barrera
        </button>
      </div>
      <ErrorNote message={save.error} />
    </form>
  );
}

const FACE_STATE_LABEL: Record<FaceState, string> = {
  loaded: 'Cargada',
  pending: 'Por cargar',
  failed: 'Con error',
  remove: 'Por quitar',
};
const FACE_STATE_TAG: Record<FaceState, string> = {
  loaded: 'verde',
  pending: 'dorada',
  failed: 'roja',
  remove: '',
};

/** Resumen de las fotos de un facial, en una línea. */
function facesText(f: FaceSummary): string {
  if (f.expected === 0 && f.remove === 0) return 'nadie con foto todavía';
  const parts = f.expected > 0 ? [`${f.loaded} de ${f.expected} cargadas`] : [];
  if (f.pending > 0) parts.push(`${f.pending} por cargar`);
  if (f.failed > 0) parts.push(`${f.failed} con error`);
  if (f.remove > 0) parts.push(`${f.remove} por quitar`);
  return parts.join(' · ');
}

/**
 * Fotos del padrón en un terminal facial: cuántas le tocan, cuántas cargó el agente y qué falló.
 * Soporte puede simular la carga, para probar sin el equipo.
 */
function FacePhotos({ device, path, canManage }: { device: Device; path: string; canManage: boolean }) {
  const router = useRouter();
  const [people, setPeople] = useState<FaceStatus[] | null>(null);
  const load = useSubmit();
  const simulation = useSubmit();
  const faces = device.faces!;

  function show() {
    void load.run(async () => setPeople((await api<{ people: FaceStatus[] }>('GET', `${path}/faces`)).people));
  }

  function simulate() {
    void simulation.run(async () => {
      setPeople((await api<{ people: FaceStatus[] }>('POST', `${path}/faces/simulate`)).people);
      router.refresh();
    });
  }

  return (
    <div className="pila" style={{ gap: '0.5rem' }}>
      <p>
        <strong>Fotos del padrón:</strong> {facesText(faces)}
      </p>
      <div className="acciones">
        <button type="button" className="boton chico secundario" disabled={load.pending} onClick={show}>
          {people ? 'Actualizar la lista' : 'Ver quiénes están'}
        </button>
        {canManage && !device.retiredAt && (
          <button type="button" className="boton chico secundario" disabled={simulation.pending} onClick={simulate}>
            Simular la carga de fotos
          </button>
        )}
      </div>
      <ErrorNote message={load.error ?? simulation.error} />
      {people &&
        (people.length === 0 ? (
          <p className="apagado">Nadie del padrón tiene foto cargada para este facial.</p>
        ) : (
          <div className="tabla-caja">
            <table aria-label={`Fotos en ${device.name}`}>
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>UF</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.personId}>
                    <td>{p.fullName}</td>
                    <td>{p.lotCodes ?? <span className="apagado">Ya no figura</span>}</td>
                    <td>
                      <span className={`etiqueta ${FACE_STATE_TAG[p.state]}`}>{FACE_STATE_LABEL[p.state]}</span>
                      {p.simulated && p.state === 'loaded' && <span className="apagado"> (simulado)</span>}
                      {p.message && <span className="apagado bloque">{p.message}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  );
}

function TagRow({ tag, base, onNotice }: { tag: VehicleTag; base: string; onNotice: (text: string) => void }) {
  const router = useRouter();
  const action = useSubmit();
  return (
    <tr>
      <td>{tag.tagNumber}</td>
      <td>
        <span className="patente">{tag.plate}</span>
      </td>
      <td>{tag.lotCode ?? 'Sin UF'}</td>
      <td>{tag.fullName ?? 'Sin titular'}</td>
      <td className="fin">
        <ConfirmButton
          label="Quitar"
          confirmLabel={`Sí, quitar el TAG de ${tag.plate}`}
          disabled={action.pending}
          onConfirm={() =>
            void action.run(async () => {
              await api('POST', `${base}/vehicle-tags/${tag.id}/remove`);
              onNotice(`Se quitó el TAG ${tag.tagNumber} de la patente ${tag.plate}.`);
              router.refresh();
            })
          }
        />
        <ErrorNote message={action.error} />
      </td>
    </tr>
  );
}
