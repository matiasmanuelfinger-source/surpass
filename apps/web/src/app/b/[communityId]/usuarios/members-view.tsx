'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { GUARD_ROLES, ROLE_LABEL, STAFF_ROLES } from '@/lib/labels';
import type { Member, Role } from '@/lib/types';

interface Person {
  userId: string;
  fullName: string;
  email: string;
  activated: boolean;
  roles: Role[];
}

interface ActivationLink {
  userId: string;
  url: string;
  expiresAt: string;
}

export function MembersView({
  communityId,
  members,
  myUserId,
  managesEveryone,
}: {
  communityId: string;
  members: Member[];
  myUserId: string;
  managesEveryone: boolean;
}) {
  const router = useRouter();
  const action = useSubmit();
  const [link, setLink] = useState<ActivationLink | null>(null);
  const [copied, setCopied] = useState(false);
  const base = `/communities/${communityId}/members`;
  const assignable = managesEveryone ? [...STAFF_ROLES, ...GUARD_ROLES] : GUARD_ROLES;

  const people = useMemo(() => {
    const byUser = new Map<string, Person>();
    for (const m of members) {
      const person = byUser.get(m.userId) ?? { ...m, roles: [] };
      person.roles.push(m.role);
      byUser.set(m.userId, person);
    }
    return [...byUser.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'es'));
  }, [members]);

  const canTouch = (role: Role) => managesEveryone || GUARD_ROLES.includes(role);

  function removeRole(userId: string, role: Role) {
    void action.run(async () => {
      await api('DELETE', `${base}/${userId}/roles/${role}`);
      router.refresh();
    });
  }

  function createLink(userId: string) {
    setCopied(false);
    void action.run(async () => {
      const result = await api<{ token: string; expiresAt: string }>('POST', `${base}/${userId}/activation-link`);
      setLink({
        userId,
        url: `${window.location.origin}/activar?token=${encodeURIComponent(result.token)}`,
        expiresAt: result.expiresAt,
      });
    });
  }

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Usuarios</h1>
          <p>
            {managesEveryone
              ? 'El personal de administración y de seguridad que ingresa a SurPass en este barrio.'
              : 'El personal de guardia que ingresa a SurPass en este barrio.'}
          </p>
        </div>
      </div>

      <ErrorNote message={action.error} />

      {people.length === 0 ? (
        <div className="vacio">
          <strong>Todavía no hay usuarios en este barrio</strong>
          Agregá al primero con el formulario de abajo.
        </div>
      ) : (
        <div className="tabla-caja" style={{ marginTop: action.error ? '0.75rem' : 0 }}>
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Correo</th>
                <th>Roles</th>
                <th>Cuenta</th>
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.userId}>
                  <td>{person.fullName}</td>
                  <td>{person.email}</td>
                  <td>
                    <span className="pila" style={{ gap: '0.375rem', alignItems: 'flex-start' }}>
                      {person.roles.map((role) => (
                        <span key={role} className="acciones" style={{ gap: '0.5rem' }}>
                          <span className="etiqueta">{ROLE_LABEL[role]}</span>
                          {canTouch(role) && person.userId !== myUserId && (
                            <ConfirmButton
                              label="Quitar"
                              confirmLabel={`Sí, quitar el rol a ${person.fullName}`}
                              disabled={action.pending}
                              onConfirm={() => removeRole(person.userId, role)}
                            />
                          )}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td>
                    {person.activated ? (
                      <span className="etiqueta verde">Activa</span>
                    ) : (
                      <span className="pila" style={{ gap: '0.375rem', alignItems: 'flex-start' }}>
                        <span className="etiqueta dorada">Sin activar</span>
                        {person.roles.every(canTouch) && (
                          <button
                            type="button"
                            className="boton chico secundario"
                            disabled={action.pending}
                            onClick={() => createLink(person.userId)}
                          >
                            Generar enlace de activación
                          </button>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {link && (
        <section className="seccion pila" aria-live="polite">
          <h2>Enlace de activación para {people.find((p) => p.userId === link.userId)?.fullName}</h2>
          <p>
            Enviale este enlace por WhatsApp o por correo. Con él elige su contraseña. Sirve una sola vez y vence el{' '}
            {new Date(link.expiresAt).toLocaleString('es-AR', { dateStyle: 'long', timeStyle: 'short', hour12: false })} h.
          </p>
          <code className="codigo-enlace">{link.url}</code>
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={copyLink}>
              Copiar enlace
            </button>
            {copied && (
              <span className="etiqueta verde" role="status">
                Enlace copiado
              </span>
            )}
          </div>
        </section>
      )}

      <section className="seccion">
        <h2>Agregar un usuario</h2>
        <AddMemberForm communityId={communityId} roles={assignable} />
      </section>
    </>
  );
}

function AddMemberForm({ communityId, roles }: { communityId: string; roles: Role[] }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      await api('POST', `/communities/${communityId}/members`, {
        fullName: data.get('fullName'),
        email: data.get('email'),
        role: data.get('role'),
      });
      form.reset();
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit}>
      <label className="campo">
        <span>Nombre y apellido</span>
        <input name="fullName" required maxLength={120} />
      </label>
      <label className="campo">
        <span>Correo</span>
        <input name="email" type="email" required maxLength={254} />
      </label>
      <label className="campo angosto">
        <span>Rol</span>
        <select name="role" defaultValue={roles.includes('guard') ? 'guard' : roles[0]}>
          {roles.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABEL[role]}
            </option>
          ))}
        </select>
      </label>
      <button className="boton" disabled={pending}>
        {pending ? 'Agregando…' : 'Agregar usuario'}
      </button>
      <ErrorNote message={error} />
    </form>
  );
}
