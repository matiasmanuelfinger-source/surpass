'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  DEVICE_BRAND_LABEL,
  DEVICE_KIND_LABEL,
  DIRECTION_LABEL,
  KIND_LABEL,
  READ_DECISION_LABEL,
  READ_DECISION_TAG,
  dayOf,
  formatDate,
  formatDayTime,
  weekdaysText,
} from '@/lib/labels';
import type { LotDetail, Sector, SectorAudience, SectorBlock, SectorRead } from '@/lib/types';

const AUDIENCE: [SectorAudience, string][] = [
  ['owner', 'Propietarios'],
  ['cohabitant', 'Convivientes'],
  ['tenant', 'Inquilinos'],
  ['employee', 'Empleados'],
  ['provider', 'Proveedores'],
];
const RESIDENTS: SectorAudience[] = ['owner', 'cohabitant', 'tenant'];
/** En la base 0 es domingo; se muestran de lunes a domingo. */
const DAYS: [number, string][] = [
  [1, 'Lun'],
  [2, 'Mar'],
  [3, 'Mié'],
  [4, 'Jue'],
  [5, 'Vie'],
  [6, 'Sáb'],
  [0, 'Dom'],
];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const SUGGESTED = ['Gimnasio', 'Sauna', 'Playroom', 'SUM'];

const BLOCK_STATE_LABEL: Record<SectorBlock['state'], string> = {
  active: 'Vigente',
  lifted: 'Levantado',
  expired: 'Vencido',
};

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

function audienceText(audience: SectorAudience[]): string {
  if (RESIDENTS.every((k) => audience.includes(k)) && audience.length === RESIDENTS.length) return 'Los residentes';
  const names = AUDIENCE.filter(([k]) => audience.includes(k)).map(([, label]) => label.toLowerCase());
  const joined = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  return joined[0].toUpperCase() + joined.slice(1);
}

function hoursText(sector: Sector): string {
  const days = weekdaysText(sector.days.map((d) => (d === 0 ? 7 : d)));
  if (!sector.opensAt) return `${days}, todo el día`;
  return `${days}, de ${sector.opensAt} a ${sector.closesAt}`;
}

function blockWho(block: SectorBlock): string {
  return block.personId ? (block.fullName ?? 'Persona del padrón') : `Toda la UF ${block.lotCode}`;
}

/** Los datos del sector tal como los pide la API, leídos del formulario. */
function sectorOf(data: FormData) {
  const opensAt = text(data, 'opensAt');
  const closesAt = text(data, 'closesAt');
  return {
    name: text(data, 'name'),
    audience: data.getAll('audience').map(String),
    days: data.getAll('days').map(Number),
    opensAt: opensAt || null,
    closesAt: closesAt || null,
  };
}

function SectorFields({ prefix, sector }: { prefix: string; sector?: Sector }) {
  return (
    <>
      <div className="ficha-fila">
        <div className="campo">
          <label htmlFor={`${prefix}-nombre`}>Nombre del sector</label>
          <input
            id={`${prefix}-nombre`}
            name="name"
            maxLength={80}
            required
            defaultValue={sector?.name}
            list={`${prefix}-sugeridos`}
            placeholder="Gimnasio"
          />
          <datalist id={`${prefix}-sugeridos`}>
            {SUGGESTED.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </div>
        <div className="campo angosto">
          <label htmlFor={`${prefix}-abre`}>Abre (opcional)</label>
          <input
            id={`${prefix}-abre`}
            name="opensAt"
            placeholder="07:00"
            pattern="([01]\d|2[0-3]):[0-5]\d"
            inputMode="numeric"
            maxLength={5}
            defaultValue={sector?.opensAt ?? ''}
          />
        </div>
        <div className="campo angosto">
          <label htmlFor={`${prefix}-cierra`}>Cierra (opcional)</label>
          <input
            id={`${prefix}-cierra`}
            name="closesAt"
            placeholder="22:00"
            pattern="([01]\d|2[0-3]):[0-5]\d"
            inputMode="numeric"
            maxLength={5}
            defaultValue={sector?.closesAt ?? ''}
          />
          <small>Las dos vacías: abierto todo el día.</small>
        </div>
      </div>
      <fieldset className="opciones">
        <legend>Quiénes entran</legend>
        {AUDIENCE.map(([value, label]) => (
          <label key={value}>
            <input
              type="checkbox"
              name="audience"
              value={value}
              defaultChecked={(sector?.audience ?? RESIDENTS).includes(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset className="opciones dias">
        <legend>Días que abre</legend>
        {DAYS.map(([value, label]) => (
          <label key={value}>
            <input
              type="checkbox"
              name="days"
              value={value}
              defaultChecked={(sector?.days ?? ALL_DAYS).includes(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
    </>
  );
}

export function SectorsView({
  communityId,
  sectors,
  lots,
  canManage,
  canBlock,
}: {
  communityId: string;
  sectors: { sector: Sector; blocks: SectorBlock[]; reads: SectorRead[] }[];
  lots: { id: string; code: string }[];
  canManage: boolean;
  canBlock: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const active = sectors.filter((s) => !s.sector.retiredAt);
  const retired = sectors.filter((s) => s.sector.retiredAt);

  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = sectorOf(new FormData(event.currentTarget));
    void form.run(async () => {
      setNotice(null);
      await api('POST', `${base}/sectors`, input);
      setNotice(
        `${input.name} quedó armado. Para que sus faciales y lectores lo controlen, pedile a soporte que los dé de alta en este sector.`,
      );
      setFormKey((k) => k + 1);
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Sectores</h1>
          <p>
            Gimnasio, sauna, playroom, SUM y cualquier lugar del barrio con su propio facial o lector. Cada sector dice
            quiénes entran, qué días y en qué horario; el equipo abre solo si la persona está en regla.
            {canBlock && ' Acá también se deja a una persona o a toda una UF sin entrar a un sector, con el motivo.'}
          </p>
        </div>
      </div>

      {canManage && (
        <NewItem label="Armar un sector" open={active.length === 0}>
          <form key={formKey} className="ficha" aria-labelledby={`${id}-alta`} onSubmit={create}>
            <h2 id={`${id}-alta`}>Armar un sector</h2>
            <p className="apagado">
              Los faciales y lectores del sector los da de alta soporte. Las fotos de los faciales son las del padrón:
              el facial del sector carga solo a quienes pueden entrar.
            </p>
            <div className="ficha-campos">
              <SectorFields prefix={`${id}-nuevo`} />
              <ErrorNote message={form.error} />
              <div className="acciones">
                <button type="submit" className="boton grande" disabled={form.pending}>
                  {form.pending ? 'Guardando…' : 'Armar el sector'}
                </button>
              </div>
            </div>
          </form>
        </NewItem>
      )}

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <section className="seccion" aria-labelledby={`${id}-lista`}>
        <h2 id={`${id}-lista`}>En servicio ({active.length})</h2>
        {active.length === 0 ? (
          <div className="vacio">
            <strong>Todavía no hay sectores</strong>
            {canManage
              ? 'Armá el primero con el formulario de arriba: por ejemplo, el gimnasio.'
              : 'Los arma la administración del barrio.'}
          </div>
        ) : (
          active.map((d) => (
            <SectorCard
              key={d.sector.id}
              {...d}
              base={base}
              lots={lots}
              canManage={canManage}
              canBlock={canBlock}
              onNotice={setNotice}
            />
          ))
        )}
      </section>

      {retired.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-baja`}>
          <h2 id={`${id}-baja`}>Dados de baja</h2>
          {retired.map((d) => (
            <SectorCard
              key={d.sector.id}
              {...d}
              base={base}
              lots={lots}
              canManage={canManage}
              canBlock={false}
              onNotice={setNotice}
            />
          ))}
        </section>
      )}
    </>
  );
}

function SectorCard({
  sector,
  blocks,
  reads,
  base,
  lots,
  canManage,
  canBlock,
  onNotice,
}: {
  sector: Sector;
  blocks: SectorBlock[];
  reads: SectorRead[];
  base: string;
  lots: { id: string; code: string }[];
  canManage: boolean;
  canBlock: boolean;
  onNotice: (text: string) => void;
}) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [editing, setEditing] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const path = `${base}/sectors/${sector.id}`;
  const devices = sector.devices.filter((d) => !d.retiredAt);
  const activeBlocks = blocks.filter((b) => b.state === 'active');
  const pastBlocks = blocks.filter((b) => b.state !== 'active');

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = sectorOf(new FormData(event.currentTarget));
    void action.run(async () => {
      await api('POST', path, input);
      setEditing(false);
      onNotice(`${input.name} quedó corregido. Los equipos del sector lo aplican desde la próxima lectura.`);
      router.refresh();
    });
  }

  const run = (fn: () => Promise<void>, message: string) =>
    void action.run(async () => {
      await fn();
      onNotice(message);
      router.refresh();
    });

  return (
    <article className={`obra${sector.retiredAt ? ' closed' : ''}`} aria-label={`Sector ${sector.name}`}>
      <div className="obra-cabeza">
        <div>
          <h3>{sector.name}</h3>
          <p>
            {audienceText(sector.audience)} · {hoursText(sector)}
          </p>
          <p className="apagado">
            {devices.length === 0
              ? 'Sin equipos todavía: pedile a soporte que dé de alta el facial o el lector de este sector.'
              : `Equipos: ${devices
                  .map(
                    (d) =>
                      `${d.name} (${DEVICE_KIND_LABEL[d.kind]} ${DEVICE_BRAND_LABEL[d.brand]}${d.direction ? `, ${DIRECTION_LABEL[d.direction].toLowerCase()}` : ''})`,
                  )
                  .join(', ')}`}
          </p>
        </div>
        <span className="acciones">
          {sector.retiredAt ? (
            <span className="etiqueta">Dado de baja</span>
          ) : activeBlocks.length > 0 ? (
            <span className="etiqueta roja">
              {activeBlocks.length === 1 ? '1 bloqueo' : `${activeBlocks.length} bloqueos`}
            </span>
          ) : null}
        </span>
      </div>

      {canManage && !editing && (
        <span className="acciones">
          {!sector.retiredAt && (
            <button type="button" className="boton chico secundario" onClick={() => setEditing(true)}>
              Corregir {sector.name}
            </button>
          )}
          {sector.retiredAt ? (
            <button
              type="button"
              className="boton chico secundario"
              disabled={action.pending}
              onClick={() =>
                run(
                  () => api('POST', `${path}/reactivate`),
                  `${sector.name} volvió a estar en servicio. Sus equipos lo controlan de nuevo.`,
                )
              }
            >
              Reactivar {sector.name}
            </button>
          ) : retiring ? (
            <>
              <button
                type="button"
                className="boton chico peligro"
                disabled={action.pending}
                onClick={() =>
                  run(async () => {
                    await api('POST', `${path}/retire`);
                    setRetiring(false);
                  }, `${sector.name} quedó dado de baja. Sus equipos ya no dejan entrar a nadie.`)
                }
              >
                Sí, dar de baja {sector.name}
              </button>
              <button type="button" className="boton chico secundario" onClick={() => setRetiring(false)}>
                Cancelar
              </button>
            </>
          ) : (
            <button type="button" className="boton chico secundario" onClick={() => setRetiring(true)}>
              Dar de baja {sector.name}
            </button>
          )}
        </span>
      )}

      {editing && (
        <form className="ficha" aria-label={`Corregir ${sector.name}`} onSubmit={save}>
          <div className="ficha-campos">
            <SectorFields prefix={`${id}-corregir`} sector={sector} />
            <span className="acciones">
              <button type="submit" className="boton chico" disabled={action.pending}>
                {action.pending ? 'Guardando…' : 'Guardar los cambios'}
              </button>
              <button type="button" className="boton chico secundario" onClick={() => setEditing(false)}>
                Cancelar
              </button>
            </span>
          </div>
        </form>
      )}
      <ErrorNote message={action.error} />

      {(canBlock || blocks.length > 0) && (
        <div className="pila">
          <h4>Quiénes no pueden entrar</h4>
          {activeBlocks.length === 0 ? (
            <p className="apagado">Nadie tiene bloqueado {sector.name}.</p>
          ) : (
            <ul className="bloqueos" aria-label={`Bloqueos vigentes en ${sector.name}`}>
              {activeBlocks.map((b) => (
                <SectorBlockItem key={b.id} block={b} base={base} canLift={canBlock} onNotice={onNotice} />
              ))}
            </ul>
          )}
          {canBlock &&
            !sector.retiredAt &&
            (blocking ? (
              <BlockForm
                sector={sector}
                base={base}
                lots={lots}
                onDone={(message) => {
                  setBlocking(false);
                  onNotice(message);
                }}
                onCancel={() => setBlocking(false)}
              />
            ) : (
              <span className="acciones">
                <button type="button" className="boton chico secundario" onClick={() => setBlocking(true)}>
                  Bloquear en {sector.name}
                </button>
              </span>
            ))}
          {pastBlocks.length > 0 && (
            <details>
              <summary>Levantados y vencidos ({pastBlocks.length})</summary>
              <ul className="bloqueos" aria-label={`Bloqueos pasados en ${sector.name}`}>
                {pastBlocks.map((b) => (
                  <SectorBlockItem key={b.id} block={b} base={base} canLift={false} onNotice={onNotice} />
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {reads.length > 0 && (
        <details>
          <summary>Últimas lecturas</summary>
          <div className="tabla-caja">
            <table aria-label={`Lecturas de ${sector.name}`}>
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Equipo</th>
                  <th>Quién</th>
                  <th>Qué pasó</th>
                </tr>
              </thead>
              <tbody>
                {reads.map((r) => (
                  <tr key={r.id}>
                    <td>{formatDayTime(r.readAt)}</td>
                    <td>
                      {r.deviceName} ({DIRECTION_LABEL[r.direction].toLowerCase()})
                    </td>
                    <td>{r.fullName ? `${r.fullName}${r.lotCode ? `, UF ${r.lotCode}` : ''}` : r.value}</td>
                    <td>
                      <span className={`etiqueta ${READ_DECISION_TAG[r.decision]}`}>
                        {READ_DECISION_LABEL[r.decision]}
                      </span>{' '}
                      {r.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </article>
  );
}

/** Elegir la UF y después a quién: toda la UF o una persona con vínculo en ella. */
function BlockForm({
  sector,
  base,
  lots,
  onDone,
  onCancel,
}: {
  sector: Sector;
  base: string;
  lots: { id: string; code: string }[];
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const loading = useSubmit();
  const [lot, setLot] = useState<LotDetail | null>(null);

  function pickLot(lotId: string) {
    setLot(null);
    if (!lotId) return;
    void loading.run(async () => {
      setLot(await api<LotDetail>('GET', `${base}/lots/${lotId}`));
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lot) return;
    const data = new FormData(event.currentTarget);
    const who = text(data, 'who');
    const person = lot.residents.find((r) => r.personId === who);
    void form.run(async () => {
      await api('POST', `${base}/sectors/${sector.id}/blocks`, {
        ...(who === 'lot' ? { lotId: lot.id } : { personId: who }),
        reason: text(data, 'reason'),
        validUntil: text(data, 'validUntil') || null,
      });
      onDone(
        who === 'lot'
          ? `Nadie de la UF ${lot.code} puede entrar a ${sector.name} mientras rija el bloqueo.`
          : `${person?.fullName ?? 'La persona'} no puede entrar a ${sector.name} mientras rija el bloqueo.`,
      );
      router.refresh();
    });
  }

  // Una persona puede figurar dos veces si tiene dos vínculos con la UF: se la ofrece una vez.
  const people = lot ? [...new Map(lot.residents.map((r) => [r.personId, r])).values()] : [];

  return (
    <form className="ficha" aria-label={`Bloquear en ${sector.name}`} onSubmit={submit}>
      <div className="ficha-campos">
        <div className="ficha-fila">
          <div className="campo angosto">
            <label htmlFor={`${id}-uf`}>UF</label>
            <select id={`${id}-uf`} required defaultValue="" onChange={(e) => pickLot(e.target.value)}>
              <option value="" disabled>
                Elegí
              </option>
              {lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code}
                </option>
              ))}
            </select>
          </div>
          <div className="campo">
            <label htmlFor={`${id}-quien`}>A quién</label>
            <select id={`${id}-quien`} name="who" required defaultValue="" disabled={!lot} key={lot?.id ?? 'nada'}>
              <option value="" disabled>
                {loading.pending ? 'Buscando…' : lot ? 'Elegí' : 'Primero elegí la UF'}
              </option>
              {lot && <option value="lot">Toda la UF {lot.code}</option>}
              {people.map((r) => (
                <option key={r.personId} value={r.personId}>
                  {r.fullName} ({KIND_LABEL[r.kind].toLowerCase()})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="ficha-fila">
          <div className="campo">
            <label htmlFor={`${id}-motivo`}>Motivo</label>
            <input id={`${id}-motivo`} name="reason" maxLength={300} required />
            <small>El equipo no lo muestra; queda en la lectura y en la auditoría.</small>
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-hasta`}>Rige hasta (opcional)</label>
            <input id={`${id}-hasta`} name="validUntil" type="date" min={dayOf(new Date())} />
            <small>Vacío: hasta que alguien lo levante.</small>
          </div>
        </div>
        <ErrorNote message={loading.error ?? form.error} />
        <span className="acciones">
          <button type="submit" className="boton chico" disabled={form.pending || !lot}>
            {form.pending ? 'Bloqueando…' : `Bloquear la entrada a ${sector.name}`}
          </button>
          <button type="button" className="boton chico secundario" onClick={onCancel}>
            Cancelar
          </button>
        </span>
      </div>
    </form>
  );
}

function SectorBlockItem({
  block,
  base,
  canLift,
  onNotice,
}: {
  block: SectorBlock;
  base: string;
  canLift: boolean;
  onNotice: (text: string) => void;
}) {
  const id = useId();
  const router = useRouter();
  const lift = useSubmit();
  const [lifting, setLifting] = useState(false);
  const who = blockWho(block);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = text(new FormData(event.currentTarget), 'reason');
    void lift.run(async () => {
      await api('POST', `${base}/sector-blocks/${block.id}/lift`, { reason });
      setLifting(false);
      onNotice(`Se levantó el bloqueo de ${who}. Desde la próxima lectura puede entrar de nuevo.`);
      router.refresh();
    });
  }

  const made = `Lo cargó ${block.createdByName} el ${formatDayTime(block.createdAt)}`;
  const history =
    block.state === 'lifted'
      ? `${made}. Lo levantó ${block.liftedByName} el ${formatDayTime(block.liftedAt!)}: ${block.liftReason}`
      : block.validUntil
        ? `${made}, ${block.state === 'expired' ? 'venció' : 'vence'} el ${formatDate(block.validUntil)}.`
        : `${made}, sin fecha de fin.`;

  return (
    <li className={`bloqueo ${block.state}`} aria-label={`Bloqueo de ${who}`}>
      <div className="bloqueo-cabeza">
        <h3>{who}</h3>
        <span className={`etiqueta ${block.state === 'active' ? 'roja' : ''}`}>{BLOCK_STATE_LABEL[block.state]}</span>
      </div>
      <p>
        <strong>Motivo:</strong> {block.reason}
      </p>
      <p className="apagado">{history}</p>
      {canLift &&
        block.state === 'active' &&
        (lifting ? (
          <form className="pila levantar" onSubmit={submit}>
            <div className="campo">
              <label htmlFor={`${id}-motivo`}>Por qué se levanta</label>
              <input id={`${id}-motivo`} name="reason" maxLength={300} required autoFocus />
            </div>
            <ErrorNote message={lift.error} />
            <span className="acciones">
              <button type="submit" className="boton chico" disabled={lift.pending}>
                {lift.pending ? 'Levantando…' : `Levantar el bloqueo de ${who}`}
              </button>
              <button type="button" className="boton chico secundario" onClick={() => setLifting(false)}>
                Cancelar
              </button>
            </span>
          </form>
        ) : (
          <span className="acciones">
            <button type="button" className="boton chico secundario" onClick={() => setLifting(true)}>
              Levantar el bloqueo
            </button>
          </span>
        ))}
    </li>
  );
}
