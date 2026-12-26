'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { GUARD_ROLES, ROLE_LABEL, STAFF_ROLES, formatDayTime } from '@/lib/labels';
import type { Member, Role } from '@/lib/types';
import { linkMessage, whatsappLink } from '@/lib/whatsapp';

interface Person {
  userId: string;
  fullName: string;
  email: string;
  activated: boolean;
  secondFactor: boolean;
  passwordHelpAt: string | null;
  roles: Role[];
}

/** Enlace de un solo uso: para activar una cuenta nueva o para cambiar la contraseña de una activa. */
interface ActivationLink {
  kind: 'activation' | 'reset';
  userId: string;
  url: string;
  expiresAt: string;
  /** A qué correo salió solo, si el servidor tiene correo configurado. */
  emailedTo: string | null;
}

export function MembersView({
  communityId,
  members,
  myUserId,
  managesEveryone,
  communityName,
}: {
  communityId: string;
  members: Member[];
  myUserId: string;
  managesEveryone: boolean;
  communityName: string;
}) {
  const router = useRouter();
  const action = useSubmit();
  const [link, setLink] = useState<ActivationLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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

  const nameOf = (userId: string) => people.find((p) => p.userId === userId)?.fullName ?? '';
  const canTouch = (role: Role) => managesEveryone || GUARD_ROLES.includes(role);

  function removeRole(userId: string, role: Role) {
    void action.run(async () => {
      await api('DELETE', `${base}/${userId}/roles/${role}`);
      router.refresh();
    });
  }

  function closeSessions(userId: string) {
    setLink(null);
    setNotice(null);
    void action.run(async () => {
      await api('POST', `${base}/${userId}/close-sessions`);
      setNotice(
        `Se cerraron todas las sesiones de ${nameOf(userId)}. Su contraseña no cambió: para seguir, vuelve a ingresar con la misma.`,
      );
    });
  }

  function resetSecondFactor(userId: string) {
    setLink(null);
    setNotice(null);
    void action.run(async () => {
      await api('POST', `${base}/${userId}/reset-second-factor`);
      setNotice(
        `Le quitaste el doble factor a ${nameOf(userId)} y se cerraron sus sesiones. Entra con su contraseña; si administra, le va a pedir activarlo de nuevo.`,
      );
      router.refresh();
    });
  }

  function createLink(userId: string, kind: ActivationLink['kind'] = 'activation') {
    setNotice(null);
    setCopied(false);
    setLink(null);
    void action.run(async () => {
      const route = kind === 'activation' ? 'activation-link' : 'password-reset-link';
      const page = kind === 'activation' ? 'activar' : 'cambiar-clave';
      const result = await api<{ token: string; expiresAt: string; emailedTo?: string | null }>('POST', `${base}/${userId}/${route}`);
      setLink({
        kind,
        userId,
        url: `${window.location.origin}/${page}?token=${encodeURIComponent(result.token)}`,
        expiresAt: result.expiresAt,
        emailedTo: result.emailedTo ?? null,
      });
      // Si la persona lo había pedido desde el ingreso, el pedido queda atendido.
      router.refresh();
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
      {people.some((p) => p.passwordHelpAt) && (
        <p className="aviso" role="status">
          {(() => {
            const asked = people.filter((p) => p.passwordHelpAt);
            return asked.length === 1
              ? `${asked[0].fullName} pidió desde el ingreso cambiar su contraseña.`
              : `${asked.length} personas pidieron desde el ingreso cambiar su contraseña.`;
          })()}{' '}
          Antes de mandar el enlace, confirmá por teléfono que lo pidió esa persona.
        </p>
      )}

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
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
                      <span className="pila" style={{ gap: '0.375rem', alignItems: 'flex-start' }}>
                        <span className="acciones" style={{ gap: '0.375rem' }}>
                          <span className="etiqueta verde">Activa</span>
                          {person.secondFactor && <span className="etiqueta">Doble factor</span>}
                        </span>
                        {person.passwordHelpAt && (
                          <span className="pila" style={{ gap: '0.125rem' }}>
                            <span className="etiqueta roja">Pidió una contraseña nueva</span>
                            <small className="apagado">{formatDayTime(person.passwordHelpAt)}</small>
                          </span>
                        )}
                        {person.roles.every(canTouch) && person.userId !== myUserId && (
                          <details className="menu-acciones">
                            <summary>Acciones</summary>
                            <div>
                              <button
                                type="button"
                                className="boton chico secundario"
                                disabled={action.pending}
                                aria-label={`Generar enlace para cambiar la contraseña de ${person.fullName}`}
                                onClick={() => createLink(person.userId, 'reset')}
                              >
                                Generar enlace para cambiar la contraseña
                              </button>
                              {person.secondFactor && (
                                <ConfirmButton
                                  label="Quitar el doble factor"
                                  confirmLabel={`Sí, quitar el doble factor de ${person.fullName}`}
                                  disabled={action.pending}
                                  onConfirm={() => resetSecondFactor(person.userId)}
                                />
                              )}
                              <ConfirmButton
                                label="Cerrar sus sesiones"
                                confirmLabel={`Sí, cerrar las sesiones de ${person.fullName}`}
                                disabled={action.pending}
                                onConfirm={() => closeSessions(person.userId)}
                              />
                            </div>
                          </details>
                        )}
                      </span>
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
        <LinkTitle link={link} name={people.find((p) => p.userId === link.userId)?.fullName ?? ''}>
          <p>
            {link.kind === 'activation'
              ? 'Enviale este enlace por WhatsApp o por correo. Con él elige su contraseña.'
              : 'Enviale este enlace por WhatsApp o por correo. Con él elige una contraseña nueva. Hasta que lo use, su contraseña actual sigue sirviendo.'}{' '}
            Sirve una sola vez y vence el{' '}
            {new Date(link.expiresAt).toLocaleString('es-AR', { dateStyle: 'long', timeStyle: 'short', hour12: false })}{' '}
            h.
          </p>
          {link.emailedTo && (
            <p className="aviso exito" role="status">
              Ya se lo mandamos por correo a {link.emailedTo}. Si no le llega, mandáselo por WhatsApp.
            </p>
          )}
          <code className="codigo-enlace">{link.url}</code>
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={copyLink}>
              Copiar enlace
            </button>
            <a
              className="boton dorado"
              href={whatsappLink(null, linkMessage(link.kind, nameOf(link.userId), communityName, link.url))}
              target="_blank"
              rel="noreferrer"
            >
              Enviar por WhatsApp a {nameOf(link.userId)}
            </a>
            {copied && (
              <span className="etiqueta verde" role="status">
                Enlace copiado
              </span>
            )}
          </div>
        </LinkTitle>
      )}

      <section className="seccion">
        <h2>Agregar un usuario</h2>
        <AddMemberForm communityId={communityId} roles={assignable} />
      </section>
    </>
  );
}

/** Sección con el enlace recién generado, titulada según para qué sirve. */
function LinkTitle({ link, name, children }: { link: ActivationLink; name: string; children: React.ReactNode }) {
  const title =
    link.kind === 'activation' ? `Enlace de activación para ${name}` : `Enlace para cambiar la contraseña de ${name}`;
  return (
    <section className="seccion pila" aria-live="polite" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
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
