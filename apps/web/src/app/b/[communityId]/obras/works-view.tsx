'use client';

import { useRouter } from 'next/navigation';
import { Fragment, useId, useState } from 'react';
import { InsuranceDocuments } from '@/components/insurance-documents';
import { ConfirmButton, ErrorNote, HourInput, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { WORKER_STATE_LABEL, dayOf, formatDate, formatDocument, weekdaysText } from '@/lib/labels';
import type { Work } from '@/lib/types';

const DAYS = [
  [1, 'Lun'],
  [2, 'Mar'],
  [3, 'Mié'],
  [4, 'Jue'],
  [5, 'Vie'],
  [6, 'Sáb'],
  [7, 'Dom'],
] as const;

const STATE_LABEL: Record<Work['state'], string> = {
  upcoming: 'Por empezar',
  active: 'En curso',
  ended: 'Vencida',
  closed: 'Terminada',
};
const STATE_TAG: Record<Work['state'], string> = { upcoming: 'dorada', active: 'verde', ended: 'roja', closed: '' };

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const days = (data: FormData) => data.getAll('weekdays').map(Number);

/** Días de la semana para marcar, con los de lunes a viernes marcados de entrada. */
function DayPicker({ name, initial }: { name: string; initial: number[] }) {
  return (
    <fieldset className="opciones dias">
      <legend>Días de trabajo</legend>
      {DAYS.map(([value, label]) => (
        <label key={value}>
          <input type="checkbox" name={name} value={value} defaultChecked={initial.includes(value)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

export function WorksView({
  communityId,
  works,
  lots,
}: {
  communityId: string;
  works: Work[];
  lots: { id: string; code: string }[];
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}/works`;
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const today = dayOf(new Date());
  const current = works.filter((w) => w.state === 'active' || w.state === 'upcoming');
  const past = works.filter((w) => w.state === 'ended' || w.state === 'closed');

  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void form.run(async () => {
      setNotice(null);
      const made = await api<Work>('POST', base, {
        lotId: text(data, 'lotId'),
        description: text(data, 'description'),
        contractor: text(data, 'contractor'),
        managerName: text(data, 'managerName'),
        managerPhone: text(data, 'managerPhone'),
        validFrom: text(data, 'validFrom'),
        validUntil: text(data, 'validUntil'),
        weekdays: days(data),
        timeFrom: text(data, 'timeFrom'),
        timeUntil: text(data, 'timeUntil'),
      });
      setNotice(`Obra cargada en la UF ${made.lotCode}. Ahora sumá a su personal con el seguro al día.`);
      setFormKey((k) => k + 1);
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Obras</h1>
          <p>Las obras de las UF y su personal.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>
              La guardia deja entrar a cada persona solo si la obra está en curso, es día y hora de trabajo y su seguro
              no venció. Si no, el puesto le dice por qué.
            </p>
          </details>
        </div>
      </div>

      <NewItem label="Cargar una obra" open={current.length === 0}>
        <form key={formKey} className="ficha" aria-labelledby={`${id}-titulo`} onSubmit={create}>
          <h2 id={`${id}-titulo`}>Cargar una obra</h2>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo angosto">
                <label htmlFor={`${id}-uf`}>UF</label>
                <select id={`${id}-uf`} name="lotId" required defaultValue="">
                  <option value="" disabled>
                    Elegí
                  </option>
                  {lots.map((lot) => (
                    <option key={lot.id} value={lot.id}>
                      {lot.code}
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo">
                <label htmlFor={`${id}-que`}>Qué obra es</label>
                <input
                  id={`${id}-que`}
                  name="description"
                  maxLength={200}
                  required
                  placeholder="Construcción de vivienda"
                />
              </div>
            </div>
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-empresa`}>Empresa o constructor</label>
                <input id={`${id}-empresa`} name="contractor" maxLength={120} required />
              </div>
              <div className="campo">
                <label htmlFor={`${id}-responsable`}>Responsable en la obra (opcional)</label>
                <input id={`${id}-responsable`} name="managerName" maxLength={120} />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-telefono`}>Su teléfono</label>
                <input id={`${id}-telefono`} name="managerPhone" type="tel" maxLength={40} />
              </div>
            </div>
            <div className="ficha-fila">
              <div className="campo angosto">
                <label htmlFor={`${id}-desde`}>Desde</label>
                <input id={`${id}-desde`} name="validFrom" type="date" required defaultValue={today} />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-hasta`}>Hasta</label>
                <input id={`${id}-hasta`} name="validUntil" type="date" required min={today} />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-entrada`}>Desde la hora</label>
                <HourInput id={`${id}-entrada`} name="timeFrom" required defaultValue="08:00" />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-salida`}>Hasta la hora</label>
                <HourInput id={`${id}-salida`} name="timeUntil" required defaultValue="17:00" />
              </div>
            </div>
            <DayPicker name="weekdays" initial={[1, 2, 3, 4, 5]} />
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Cargando…' : 'Cargar la obra'}
              </button>
            </div>
          </div>
        </form>
      </NewItem>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <section className="seccion" aria-labelledby={`${id}-curso`}>
        <h2 id={`${id}-curso`}>En curso y por empezar ({current.length})</h2>
        {current.length === 0 ? (
          <div className="vacio">
            <strong>No hay obras en curso</strong>
            Cuando cargues una aparece acá, con su personal.
          </div>
        ) : (
          current.map((work) => (
            <WorkCard key={work.id} communityId={communityId} work={work} base={base} onNotice={setNotice} />
          ))
        )}
      </section>

      {past.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-pasadas`}>
          <h2 id={`${id}-pasadas`}>Vencidas y terminadas</h2>
          {past.map((work) => (
            <WorkCard key={work.id} communityId={communityId} work={work} base={base} onNotice={setNotice} />
          ))}
        </section>
      )}
    </>
  );
}

function WorkCard({
  communityId,
  work,
  base,
  onNotice,
}: {
  communityId: string;
  work: Work;
  base: string;
  onNotice: (text: string) => void;
}) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [mode, setMode] = useState<'idle' | 'schedule' | 'close'>('idle');
  const [renewing, setRenewing] = useState<string | null>(null);
  /** Obrero del que se están mirando los seguros cargados. */
  const [files, setFiles] = useState<string | null>(null);
  const [workerKey, setWorkerKey] = useState(0);
  const path = `${base}/${work.id}`;
  const open = work.state !== 'closed';
  const today = dayOf(new Date());

  const run = (fn: () => Promise<void>, message: string) =>
    void action.run(async () => {
      await fn();
      onNotice(message);
      setMode('idle');
      setRenewing(null);
      router.refresh();
    });

  function submitSchedule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(
      () =>
        api('PATCH', path, {
          validUntil: text(data, 'validUntil'),
          weekdays: days(data),
          timeFrom: text(data, 'timeFrom'),
          timeUntil: text(data, 'timeUntil'),
        }),
      `Se actualizó la obra de la UF ${work.lotCode}.`,
    );
  }

  function submitClose(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = text(new FormData(event.currentTarget), 'reason');
    run(
      () => api('POST', `${path}/close`, { reason }),
      `La obra de la UF ${work.lotCode} quedó terminada. Ya no entra nadie por ella.`,
    );
  }

  function submitWorker(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const fullName = text(data, 'fullName');
    run(async () => {
      await api('POST', `${path}/workers`, {
        fullName,
        documentNumber: text(data, 'documentNumber'),
        insuranceUntil: text(data, 'insuranceUntil'),
      });
      setWorkerKey((k) => k + 1);
    }, `${fullName} quedó en la obra de la UF ${work.lotCode}.`);
  }

  function submitRenewal(event: React.FormEvent<HTMLFormElement>, workerId: string, fullName: string) {
    event.preventDefault();
    const insuranceUntil = text(new FormData(event.currentTarget), 'insuranceUntil');
    run(() => api('PATCH', `${path}/workers/${workerId}`, { insuranceUntil }), `Se renovó el seguro de ${fullName}.`);
  }

  return (
    <article className={`obra ${work.state}`} aria-label={`Obra de la UF ${work.lotCode}`}>
      <div className="obra-cabeza">
        <h3>
          UF {work.lotCode}: {work.description}
        </h3>
        <span className={`etiqueta ${STATE_TAG[work.state]}`}>{STATE_LABEL[work.state]}</span>
      </div>
      <p>
        {work.contractor}
        {work.managerName && (
          <>
            {' '}
            · responsable {work.managerName}
            {work.managerPhone && <> ({work.managerPhone})</>}
          </>
        )}
      </p>
      <p>
        Del {formatDate(work.validFrom)} al {formatDate(work.validUntil)} · {weekdaysText(work.weekdays)}, de{' '}
        {work.timeFrom} a {work.timeUntil}
      </p>
      {work.closeReason && (
        <p className="apagado">
          <strong>Por qué se terminó:</strong> {work.closeReason}
        </p>
      )}

      <table className="obra-personal" aria-label={`Personal de la obra de la UF ${work.lotCode}`}>
        <thead>
          <tr>
            <th>Nombre</th>
            <th>Documento</th>
            <th>Seguro hasta</th>
            {open && <th className="ancha">Acciones</th>}
          </tr>
        </thead>
        <tbody>
          {work.workers.length === 0 && (
            <tr>
              <td colSpan={open ? 4 : 3} className="apagado">
                Todavía no hay personal cargado.
              </td>
            </tr>
          )}
          {work.workers.map((worker) => (
            <Fragment key={worker.id}>
              <tr>
                <td>{worker.fullName}</td>
                <td>{formatDocument(worker.documentNumber)}</td>
                <td>
                  {formatDate(worker.insuranceUntil)}
                  {worker.state === 'insurance_expired' && (
                    <span className="etiqueta roja">{WORKER_STATE_LABEL.insurance_expired}</span>
                  )}
                  <button
                    type="button"
                    className="enlace bloque"
                    aria-expanded={files === worker.id}
                    aria-label={`Seguros y ART de ${worker.fullName}`}
                    onClick={() => setFiles(files === worker.id ? null : worker.id)}
                  >
                    {worker.insuranceDocuments === 0
                      ? 'Cargar PDF o foto'
                      : `${worker.insuranceDocuments} ${worker.insuranceDocuments === 1 ? 'archivo' : 'archivos'}`}
                  </button>
                </td>
                {open && (
                  <td>
                    {renewing === worker.id ? (
                      <form className="renombrar" onSubmit={(e) => submitRenewal(e, worker.id, worker.fullName)}>
                        <input
                          name="insuranceUntil"
                          type="date"
                          min={today}
                          required
                          aria-label={`Seguro nuevo de ${worker.fullName}, hasta`}
                        />
                        <button className="boton chico" disabled={action.pending}>
                          Guardar
                        </button>
                        <button type="button" className="boton chico secundario" onClick={() => setRenewing(null)}>
                          Cancelar
                        </button>
                      </form>
                    ) : (
                      <span className="acciones">
                        <button
                          type="button"
                          className="boton chico secundario"
                          aria-label={`Renovar el seguro de ${worker.fullName}`}
                          onClick={() => setRenewing(worker.id)}
                        >
                          Renovar seguro
                        </button>
                        <ConfirmButton
                          label={`Quitar a ${worker.fullName}`}
                          confirmLabel={`Sí, quitar a ${worker.fullName}`}
                          disabled={action.pending}
                          onConfirm={() =>
                            run(
                              () => api('POST', `${path}/workers/${worker.id}/remove`),
                              `${worker.fullName} ya no figura en la obra.`,
                            )
                          }
                        />
                      </span>
                    )}
                  </td>
                )}
              </tr>
              {files === worker.id && (
                <tr className="seguros-fila">
                  <td colSpan={open ? 4 : 3}>
                    <InsuranceDocuments
                      communityId={communityId}
                      path={`works/${work.id}/workers/${worker.id}/insurance-documents`}
                      who={worker.fullName}
                      canUpload={open}
                      onUploaded={() => router.refresh()}
                    />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>

      {open && (
        <form
          key={workerKey}
          className="ficha-fila obra-sumar"
          onSubmit={submitWorker}
          aria-label={`Sumar personal a la obra de la UF ${work.lotCode}`}
        >
          <div className="campo">
            <label htmlFor={`${id}-nombre`}>Nombre y apellido</label>
            <input id={`${id}-nombre`} name="fullName" maxLength={120} required />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-dni`}>Documento</label>
            <input id={`${id}-dni`} name="documentNumber" inputMode="numeric" maxLength={20} required />
          </div>
          <div className="campo angosto">
            <label htmlFor={`${id}-seguro`}>Seguro hasta</label>
            <input id={`${id}-seguro`} name="insuranceUntil" type="date" min={today} required />
          </div>
          <div className="campo angosto al-pie">
            <button type="submit" className="boton" disabled={action.pending}>
              Sumar a la obra
            </button>
          </div>
        </form>
      )}

      <ErrorNote message={action.error} />

      {open && mode === 'idle' && (
        <span className="acciones">
          <button type="button" className="boton chico secundario" onClick={() => setMode('schedule')}>
            Cambiar plazo u horario
          </button>
          <button type="button" className="boton chico secundario" onClick={() => setMode('close')}>
            Dar por terminada
          </button>
        </span>
      )}
      {mode === 'schedule' && (
        <form
          className="ficha-campos"
          onSubmit={submitSchedule}
          aria-label={`Plazo y horario de la obra de la UF ${work.lotCode}`}
        >
          <div className="ficha-fila">
            <div className="campo angosto">
              <label htmlFor={`${id}-nuevo-hasta`}>Hasta</label>
              <input
                id={`${id}-nuevo-hasta`}
                name="validUntil"
                type="date"
                required
                defaultValue={work.validUntil}
                min={work.validFrom}
              />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-nueva-entrada`}>Desde la hora</label>
              <HourInput id={`${id}-nueva-entrada`} name="timeFrom" required defaultValue={work.timeFrom} />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-nueva-salida`}>Hasta la hora</label>
              <HourInput id={`${id}-nueva-salida`} name="timeUntil" required defaultValue={work.timeUntil} />
            </div>
          </div>
          <DayPicker name="weekdays" initial={work.weekdays} />
          <span className="acciones">
            <button type="submit" className="boton chico" disabled={action.pending}>
              Guardar cambios
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setMode('idle')}>
              Cancelar
            </button>
          </span>
        </form>
      )}
      {mode === 'close' && (
        <form className="ficha-campos" onSubmit={submitClose}>
          <div className="campo">
            <label htmlFor={`${id}-motivo`}>Por qué se termina</label>
            <input id={`${id}-motivo`} name="reason" maxLength={300} required autoFocus />
          </div>
          <span className="acciones">
            <button type="submit" className="boton chico" disabled={action.pending}>
              Dar por terminada la obra
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setMode('idle')}>
              Cancelar
            </button>
          </span>
        </form>
      )}
    </article>
  );
}
