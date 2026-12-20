'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote, NewItem } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { dayOf, formatDate, formatDayTime, formatDocument } from '@/lib/labels';
import type { Block } from '@/lib/types';

const STATE_LABEL: Record<Block['state'], string> = {
  active: 'Vigente',
  lifted: 'Levantado',
  expired: 'Vencido',
};
const STATE_TAG: Record<Block['state'], string> = {
  active: 'roja',
  lifted: '',
  expired: '',
};

/** Lo que identifica a la persona bloqueada: el puesto la frena por esto, no por el nombre. */
function identity(block: Block): string {
  return [
    block.documentNumber && `DNI ${formatDocument(block.documentNumber)}`,
    block.plate && `patente ${block.plate}`,
    !block.documentNumber && !block.plate && 'persona del padrón',
  ]
    .filter(Boolean)
    .join(' · ');
}

function history(block: Block): string {
  const made = `Lo cargó ${block.createdByName} el ${formatDayTime(block.createdAt)}`;
  if (block.state === 'lifted')
    return `${made}. Lo levantó ${block.liftedByName} el ${formatDayTime(block.liftedAt!)}.`;
  if (block.validUntil)
    return `${made}, ${block.state === 'expired' ? 'venció' : 'vence'} el ${formatDate(block.validUntil)}.`;
  return `${made}, sin fecha de fin.`;
}

export function BlocksView({ communityId, blocks }: { communityId: string; blocks: Block[] }) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}/blocks`;
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const active = blocks.filter((b) => b.state === 'active');
  const past = blocks.filter((b) => b.state !== 'active');

  function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const fullName = text('fullName');
    void form.run(async () => {
      setNotice(null);
      await api('POST', base, {
        fullName,
        documentNumber: text('documentNumber'),
        plate: text('plate'),
        reason: text('reason'),
        validUntil: text('validUntil') || null,
      });
      setNotice(
        `${fullName} quedó bloqueado. El puesto lo ve en rojo al buscarlo y SurPass no deja registrarle el ingreso.`,
      );
      setFormKey((k) => k + 1);
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Bloqueos</h1>
          <p>Personas o vehículos que no pueden entrar al barrio.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>
              La guardia los ve en rojo cuando los busca, y SurPass no deja registrarles el ingreso ni pedir la consulta
              a la UF mientras el bloqueo esté vigente.
            </p>
          </details>
        </div>
      </div>

      <NewItem label="Bloquear un ingreso" open={active.length === 0}>
        <form key={formKey} className="ficha" aria-labelledby={`${id}-titulo`} onSubmit={create}>
          <h2 id={`${id}-titulo`}>Bloquear un ingreso</h2>
          <p className="apagado">
            Cargá el documento, la patente o las dos cosas: la guardia frena por esos datos, no por el nombre. Un
            bloqueo no se borra; cuando deje de regir, levantalo y queda en la historia.
          </p>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-nombre`}>Nombre y apellido</label>
                <input id={`${id}-nombre`} name="fullName" maxLength={120} required />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-dni`}>Documento</label>
                <input id={`${id}-dni`} name="documentNumber" inputMode="numeric" maxLength={20} />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-patente`}>Patente</label>
                <input id={`${id}-patente`} name="plate" maxLength={10} />
              </div>
            </div>
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-motivo`}>Motivo</label>
                <input id={`${id}-motivo`} name="reason" maxLength={300} required />
                <small>La guardia lo lee en el puesto. Escribilo como para que lo entienda quien no estuvo.</small>
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-hasta`}>Rige hasta (opcional)</label>
                <input id={`${id}-hasta`} name="validUntil" type="date" min={dayOf(new Date())} />
                <small>Vacío: rige hasta que alguien lo levante.</small>
              </div>
            </div>
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Bloqueando…' : 'Bloquear el ingreso'}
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

      <section className="seccion" aria-labelledby={`${id}-vigentes`}>
        <h2 id={`${id}-vigentes`}>Vigentes ({active.length})</h2>
        {active.length === 0 ? (
          <div className="vacio">
            <strong>No hay nadie bloqueado</strong>
            Cuando cargues un bloqueo aparece acá y en la búsqueda del puesto.
          </div>
        ) : (
          <ul className="bloqueos" aria-label="Bloqueos vigentes">
            {active.map((block) => (
              <BlockItem key={block.id} block={block} base={base} onLifted={setNotice} />
            ))}
          </ul>
        )}
      </section>

      {past.length > 0 && (
        <section className="seccion" aria-labelledby={`${id}-historia`}>
          <h2 id={`${id}-historia`}>Levantados y vencidos</h2>
          <ul className="bloqueos" aria-label="Bloqueos levantados y vencidos">
            {past.map((block) => (
              <BlockItem key={block.id} block={block} base={base} onLifted={setNotice} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function BlockItem({ block, base, onLifted }: { block: Block; base: string; onLifted: (text: string) => void }) {
  const id = useId();
  const router = useRouter();
  const lift = useSubmit();
  const [lifting, setLifting] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    void lift.run(async () => {
      await api('POST', `${base}/${block.id}/lift`, { reason });
      onLifted(`Se levantó el bloqueo de ${block.fullName}. Desde ahora puede entrar como cualquier visita.`);
      setLifting(false);
      router.refresh();
    });
  }

  return (
    <li className={`bloqueo ${block.state}`} aria-label={`Bloqueo de ${block.fullName}`}>
      <div className="bloqueo-cabeza">
        <h3>{block.fullName}</h3>
        <span className={`etiqueta ${STATE_TAG[block.state]}`}>{STATE_LABEL[block.state]}</span>
      </div>
      <p>{identity(block)}</p>
      <p>
        <strong>Motivo:</strong> {block.reason}
      </p>
      {block.state === 'lifted' && (
        <p>
          <strong>Por qué se levantó:</strong> {block.liftReason}
        </p>
      )}
      <p className="apagado">{history(block)}</p>
      {block.state === 'active' &&
        (lifting ? (
          <form className="pila levantar" onSubmit={submit}>
            <div className="campo">
              <label htmlFor={`${id}-motivo`}>Por qué se levanta</label>
              <input id={`${id}-motivo`} name="reason" maxLength={300} required autoFocus />
            </div>
            <ErrorNote message={lift.error} />
            <span className="acciones">
              <button type="submit" className="boton chico" disabled={lift.pending}>
                {lift.pending ? 'Levantando…' : `Levantar el bloqueo de ${block.fullName}`}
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
