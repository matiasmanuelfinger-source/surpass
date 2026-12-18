'use client';

import { useRouter } from 'next/navigation';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { Gate, GuardPost } from '@/lib/types';

export function GatesView({ communityId, gates, posts }: { communityId: string; gates: Gate[]; posts: GuardPost[] }) {
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Accesos y puestos</h1>
          <p>
            Un acceso es una entrada del barrio, como la portería principal. Un puesto es cada computadora o garita
            de guardia que trabaja en ese acceso.
          </p>
        </div>
      </div>

      {gates.length === 0 ? (
        <div className="vacio">
          <strong>Este barrio todavía no tiene accesos</strong>
          Agregá el primero con el formulario de abajo.
        </div>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Acceso</th>
                <th>Puestos de guardia</th>
                <th>Agregar un puesto</th>
              </tr>
            </thead>
            <tbody>
              {gates.map((gate) => {
                const own = posts.filter((p) => p.gateId === gate.id);
                return (
                  <tr key={gate.id}>
                    <td style={{ fontWeight: 600 }}>{gate.name}</td>
                    <td>
                      {own.length === 0 ? (
                        <span className="apagado">Sin puestos</span>
                      ) : (
                        <span className="acciones" style={{ gap: '0.375rem' }}>
                          {own.map((post) => (
                            <span key={post.id} className="etiqueta">
                              {post.name}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td>
                      <NameForm
                        label={`Nombre del puesto nuevo en ${gate.name}`}
                        button="Agregar puesto"
                        path={`/communities/${communityId}/gates/${gate.id}/posts`}
                        compact
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <section className="seccion">
        <h2>Agregar un acceso</h2>
        <NameForm label="Nombre del acceso" button="Agregar acceso" path={`/communities/${communityId}/gates`} />
      </section>
    </>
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
        <span className="acciones" style={{ gap: '0.5rem', flexWrap: 'nowrap' }}>
          <input name="name" required maxLength={80} aria-label={label} placeholder="Ej.: Garita 1" style={{ minWidth: '9rem' }} />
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
