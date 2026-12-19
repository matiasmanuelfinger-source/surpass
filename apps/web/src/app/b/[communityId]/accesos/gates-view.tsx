'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { Gate, GuardPost } from '@/lib/types';

/** Un acceso o un puesto: se renombran, se dan de baja y se reactivan igual. */
interface Place {
  id: string;
  name: string;
  path: string;
}

export function GatesView({ communityId, gates, posts }: { communityId: string; gates: Gate[]; posts: GuardPost[] }) {
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const change = useSubmit();
  // El error de una baja se muestra en el acceso donde se pidió, no arriba de todo.
  const [changedGate, setChangedGate] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  function setActive(gateId: string, place: Place, active: boolean) {
    setChangedGate(gateId);
    void change.run(async () => {
      await api('PATCH', place.path, { active });
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Accesos y puestos</h1>
          <p>Un acceso es una entrada del barrio, como la portería principal.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>Un puesto es cada computadora o garita de guardia que trabaja en ese acceso. Lo que se da de baja deja de ofrecerse a la guardia y conserva su historia.</p>
          </details>
        </div>
      </div>

      {gates.length === 0 ? (
        <div className="vacio">
          <strong>Este barrio todavía no tiene accesos</strong>
          Agregá el primero con el formulario de abajo.
        </div>
      ) : (
        <div className="accesos">
          {gates.map((gate) => {
            const own = posts.filter((p) => p.gateId === gate.id);
            const gatePlace = { id: gate.id, name: gate.name, path: `${base}/gates/${gate.id}` };
            return (
              <section key={gate.id} className={gate.active ? 'acceso' : 'acceso de-baja'} aria-label={`Acceso ${gate.name}`}>
                <div className="acceso-cabeza">
                  {renaming === gate.id ? (
                    <RenameForm place={gatePlace} onDone={() => setRenaming(null)} />
                  ) : (
                    <>
                      <div className="acceso-nombre">
                        <h2>{gate.name}</h2>
                        {!gate.active && <span className="etiqueta">Dado de baja</span>}
                      </div>
                      <span className="acciones al-fin">
                        <button
                          type="button"
                          className="boton chico secundario"
                          aria-label={`Cambiar nombre de ${gate.name}`}
                          onClick={() => setRenaming(gate.id)}
                        >
                          Cambiar nombre
                        </button>
                        {gate.active ? (
                          <ConfirmButton
                            label="Dar de baja el acceso"
                            confirmLabel={`Sí, dar de baja ${gate.name}`}
                            disabled={change.pending}
                            onConfirm={() => setActive(gate.id, gatePlace, false)}
                          />
                        ) : (
                          <button
                            type="button"
                            className="boton chico secundario"
                            disabled={change.pending}
                            onClick={() => setActive(gate.id, gatePlace, true)}
                          >
                            Reactivar el acceso
                          </button>
                        )}
                      </span>
                    </>
                  )}
                </div>

                {own.length === 0 ? (
                  <p className="apagado">Sin puestos</p>
                ) : (
                  <ul className="acceso-puestos" aria-label={`Puestos de ${gate.name}`}>
                    {own.map((post) => {
                      const postPlace = { id: post.id, name: post.name, path: `${base}/guard-posts/${post.id}` };
                      return (
                        <li key={post.id} className={post.active ? undefined : 'de-baja'}>
                          {renaming === post.id ? (
                            <RenameForm place={postPlace} onDone={() => setRenaming(null)} />
                          ) : (
                            <>
                              <span className="acceso-nombre">
                                <strong>{post.name}</strong>
                                {!post.active && <span className="etiqueta">Dado de baja</span>}
                              </span>
                              <span className="acciones al-fin">
                                <button
                                  type="button"
                                  className="boton chico secundario"
                                  aria-label={`Cambiar nombre de ${post.name}`}
                                  onClick={() => setRenaming(post.id)}
                                >
                                  Cambiar nombre
                                </button>
                                {post.active ? (
                                  <ConfirmButton
                                    label="Dar de baja"
                                    confirmLabel={`Sí, dar de baja ${post.name}`}
                                    disabled={change.pending}
                                    onConfirm={() => setActive(gate.id, postPlace, false)}
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    className="boton chico secundario"
                                    aria-label={`Reactivar ${post.name}`}
                                    disabled={change.pending}
                                    onClick={() => setActive(gate.id, postPlace, true)}
                                  >
                                    Reactivar
                                  </button>
                                )}
                              </span>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {changedGate === gate.id && <ErrorNote message={change.error} />}

                {gate.active && (
                  <NameForm
                    label={`Nombre del puesto nuevo en ${gate.name}`}
                    button="Agregar puesto"
                    path={`${base}/gates/${gate.id}/posts`}
                    compact
                  />
                )}
              </section>
            );
          })}
        </div>
      )}

      <section className="seccion">
        <h2>Agregar un acceso</h2>
        <NameForm label="Nombre del acceso" button="Agregar acceso" path={`${base}/gates`} />
      </section>
    </>
  );
}

/** Cambia el nombre en el lugar, sin salir de la lista. */
function RenameForm({ place, onDone }: { place: Place; onDone: () => void }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (name === place.name) return onDone();
    void run(async () => {
      await api('PATCH', place.path, { name });
      onDone();
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="pila" style={{ gap: '0.375rem', flex: '1 1 auto' }}>
      <span className="renombrar">
        <input name="name" required maxLength={80} defaultValue={place.name} aria-label={`Nombre nuevo de ${place.name}`} autoFocus />
        <button className="boton chico" disabled={pending}>
          {pending ? 'Guardando…' : 'Guardar nombre'}
        </button>
        <button type="button" className="boton chico secundario" onClick={onDone}>
          Cancelar
        </button>
      </span>
      <ErrorNote message={error} />
    </form>
  );
}

/** Formulario de un solo campo: sirve para accesos y para puestos. */
function NameForm({ label, button, path, compact }: { label: string; button: string; path: string; compact?: boolean }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = new FormData(form).get('name');
    void run(async () => {
      await api('POST', path, { name });
      form.reset();
      router.refresh();
    });
  }

  if (compact) {
    return (
      <form onSubmit={submit} className="pila" style={{ gap: '0.375rem' }}>
        <span className="renombrar" style={{ flex: 'none', maxWidth: '28rem' }}>
          <input name="name" required maxLength={80} aria-label={label} placeholder="Ej.: Garita 1" />
          <button className="boton chico secundario" disabled={pending}>
            {button}
          </button>
        </span>
        <ErrorNote message={error} />
      </form>
    );
  }
  return (
    <form className="formulario" onSubmit={submit}>
      <label className="campo" style={{ maxWidth: '24rem' }}>
        <span>{label}</span>
        <input name="name" required maxLength={80} placeholder="Ej.: Portería principal" />
      </label>
      <button className="boton" disabled={pending}>
        {pending ? 'Agregando…' : button}
      </button>
      <ErrorNote message={error} />
    </form>
  );
}
