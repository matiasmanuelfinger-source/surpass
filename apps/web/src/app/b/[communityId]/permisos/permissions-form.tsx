'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { ROLE_LABEL } from '@/lib/labels';
import type { PermissionsView, Role } from '@/lib/types';

type Allowed = Record<string, Record<string, boolean>>;

const allowedOf = (view: PermissionsView): Allowed =>
  Object.fromEntries(view.roles.map((r) => [r.role, Object.fromEntries(r.actions.map((a) => [a.action, a.allowed]))]));

export function PermissionsForm({ communityId, initial }: { communityId: string; initial: PermissionsView }) {
  const [view, setView] = useState(initial);
  const [values, setValues] = useState(() => allowedOf(initial));
  const [notice, setNotice] = useState<string | null>(null);
  const { pending, error, run } = useSubmit();
  const saved = allowedOf(view);
  const dirty = view.roles.some((r) => r.actions.some((a) => values[r.role][a.action] !== saved[r.role][a.action]));

  const save = () =>
    run(async () => {
      setNotice(null);
      const roles = Object.fromEntries(
        view.roles.map((r) => [
          r.role,
          {
            granted: r.actions.filter((a) => !a.factory && values[r.role][a.action]).map((a) => a.action),
            revoked: r.actions.filter((a) => a.factory && !values[r.role][a.action]).map((a) => a.action),
          },
        ]),
      );
      const next = await api<PermissionsView>('PUT', `/communities/${communityId}/permissions`, { roles });
      setView(next);
      setValues(allowedOf(next));
      setNotice('Permisos guardados. Rigen desde ahora: cada persona los ve la próxima vez que abra una pantalla.');
    });

  const set = (role: Role, action: string, allowed: boolean) => {
    setNotice(null);
    setValues({ ...values, [role]: { ...values[role], [action]: allowed } });
  };

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Permisos del personal y la guardia</h1>
          <p>Qué puede hacer cada rol en este barrio. Lo que administra el barrio (configuración, usuarios y auditoría) no se cambia acá.</p>
          <details className="como-funciona">
            <summary>Cómo funciona</summary>
            <p>
              Cada rol viene con sus permisos de fábrica, marcados como «De fábrica». Podés sacarle uno o darle otro que
              tenga algún rol de su grupo: el personal de la administración por un lado y la guardia por el otro. Los
              permisos de la administración y de los vecinos no se ajustan.
            </p>
          </details>
        </div>
      </div>

      <form
        className="reglas"
        aria-label="Permisos del barrio"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {view.roles.map(({ role, actions }) => (
          <fieldset key={role} className="ficha reglas-grupo" aria-label={`Permisos de ${ROLE_LABEL[role]}`}>
            <legend>{ROLE_LABEL[role]}</legend>
            {actions.map(({ action, factory }) => {
              const checked = values[role][action];
              const changed = checked !== factory;
              return (
                <label key={action} className="casilla">
                  <input type="checkbox" checked={checked} onChange={(e) => set(role, action, e.target.checked)} />
                  {view.labels[action] ?? action}
                  {factory && <span className="etiqueta">De fábrica</span>}
                  {changed && (
                    <span className={`etiqueta ${checked ? 'verde' : 'roja'}`}>{checked ? 'Agregado' : 'Quitado'}</span>
                  )}
                </label>
              );
            })}
          </fieldset>
        ))}

        <ErrorNote message={error} />
        {notice && (
          <p className="aviso exito" role="status">
            {notice}
          </p>
        )}
        <div className="acciones">
          <button type="submit" className="boton grande" disabled={pending || !dirty}>
            Guardar permisos
          </button>
          {dirty && (
            <button type="button" className="boton secundario" onClick={() => setValues(allowedOf(view))}>
              Descartar cambios
            </button>
          )}
          <button
            type="button"
            className="boton secundario"
            disabled={pending}
            onClick={() =>
              setValues(
                Object.fromEntries(
                  view.roles.map((r) => [r.role, Object.fromEntries(r.actions.map((a) => [a.action, a.factory]))]),
                ),
              )
            }
          >
            Volver a los de fábrica
          </button>
        </div>
      </form>
    </>
  );
}
