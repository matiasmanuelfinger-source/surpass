'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ConfirmButton, CopyableLink, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatDocument } from '@/lib/labels';
import type { HouseholdMember, PortalLot } from '@/lib/types';
import { linkMessage, whatsappLink } from '@/lib/whatsapp';

/** Enlace de activación de alguien de la familia, para mandárselo. */
interface ActivationLink {
  fullName: string;
  phone: string | null;
  url: string;
  expiresAt: string;
}

const PORTAL_STATE = {
  none: null,
  pending: { label: 'Sin activar', tone: 'dorada' },
  active: { label: 'Con portal', tone: 'verde' },
} as const;

export function HouseholdView({
  communityId,
  communityName,
  lots,
  lot,
  members,
}: {
  communityId: string;
  communityName: string;
  lots: PortalLot[];
  lot: PortalLot;
  members: HouseholdMember[];
}) {
  const router = useRouter();
  const path = `/communities/${communityId}/lots/${lot.lotId}/household`;
  const removal = useSubmit();
  const access = useSubmit();
  const permanents = useSubmit();
  const [granting, setGranting] = useState<HouseholdMember | null>(null);
  const [editing, setEditing] = useState<HouseholdMember | null>(null);
  const [link, setLink] = useState<ActivationLink | null>(null);
  const family = members.filter((m) => m.kind === 'cohabitant');
  const staff = members.filter((m) => m.kind === 'employee');

  function showLink(member: HouseholdMember, result: { token: string; expiresAt: string }) {
    setLink({
      fullName: member.fullName,
      phone: member.phone,
      url: `${window.location.origin}/activar?token=${encodeURIComponent(result.token)}`,
      expiresAt: result.expiresAt,
    });
  }

  function grant(member: HouseholdMember, email: string) {
    setLink(null);
    void access.run(async () => {
      const result = await api<{ token: string; expiresAt: string }>('POST', `${path}/${member.linkId}/portal-access`, { email });
      setGranting(null);
      showLink(member, result);
      router.refresh();
    });
  }

  function newLink(member: HouseholdMember) {
    setLink(null);
    setGranting(null);
    void access.run(async () => {
      showLink(member, await api<{ token: string; expiresAt: string }>('POST', `${path}/${member.linkId}/activation-link`));
    });
  }

  // Solo el propietario habilita a su familia a crear autorizaciones permanentes.
  function allowPermanents(member: HouseholdMember, allowed: boolean) {
    void permanents.run(async () => {
      await api('PUT', `${path}/${member.linkId}/permanent-authorizations`, { allowed });
      router.refresh();
    });
  }

  function remove(member: HouseholdMember) {
    setLink(null);
    setGranting(null);
    void removal.run(async () => {
      await api('DELETE', `${path}/${member.linkId}`);
      router.refresh();
    });
  }

  const row = (member: HouseholdMember) => {
    const state = PORTAL_STATE[member.portal.state];
    return (
      <li key={member.linkId}>
        <div className="invitacion">
          <strong>{member.fullName}</strong>
          <span className="apagado">
            {[member.documentNumber ? `DNI ${formatDocument(member.documentNumber)}` : 'Sin documento', member.phone]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {state && <span className={`etiqueta ${state.tone}`}>{state.label}</span>}
          {member.mayAuthorizePermanent && <span className="etiqueta">Crea permanentes</span>}
        </div>
        <div className="acciones">
          <button
            type="button"
            className="boton chico secundario"
            aria-label={`Corregir los datos de ${member.fullName}`}
            onClick={() => {
              setLink(null);
              setGranting(null);
              setEditing(member);
            }}
          >
            Corregir datos
          </button>
          {member.kind === 'cohabitant' && member.portal.state === 'none' && (
            <button
              type="button"
              className="boton chico secundario"
              aria-label={`Darle acceso al portal a ${member.fullName}`}
              disabled={access.pending}
              onClick={() => {
                setLink(null);
                setGranting(member);
              }}
            >
              Darle acceso al portal
            </button>
          )}
          {lot.kind === 'owner' && member.kind === 'cohabitant' && (
            <button
              type="button"
              className="boton chico secundario"
              aria-label={
                member.mayAuthorizePermanent
                  ? `Quitarle las permanentes a ${member.fullName}`
                  : `Habilitar a ${member.fullName} a crear permanentes`
              }
              disabled={permanents.pending}
              onClick={() => allowPermanents(member, !member.mayAuthorizePermanent)}
            >
              {member.mayAuthorizePermanent ? 'Quitarle las permanentes' : 'Habilitar permanentes'}
            </button>
          )}
          {member.portal.state === 'pending' && (
            <button
              type="button"
              className="boton chico secundario"
              aria-label={`Generar un enlace nuevo para ${member.fullName}`}
              disabled={access.pending}
              onClick={() => newLink(member)}
            >
              Generar un enlace nuevo
            </button>
          )}
          <ConfirmButton
            label="Quitar del grupo"
            confirmLabel={`Sí, quitar a ${member.fullName}`}
            disabled={removal.pending}
            onConfirm={() => remove(member)}
          />
        </div>
      </li>
    );
  };

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Mi grupo familiar</h1>
          <p>
            Las personas de la UF {lot.code}
            {lot.block ? `, ${lot.block}` : ''} que cargaste vos. Entran sin que la guardia te llame.
            {lot.kind === 'tenant' && ' Tu grupo figura mientras dure tu contrato de alquiler.'}
          </p>
          {lot.kind === 'owner' && (
            <details className="como-funciona">
              <summary>Cómo funciona</summary>
              <p>
                Con «Habilitar permanentes», alguien de tu familia con acceso al portal puede crear autorizaciones
                permanentes, como vos. Si se lo quitás, las que ya creó siguen hasta que las anules en Invitaciones.
              </p>
            </details>
          )}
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

      <AddMemberForm path={path} onAdded={() => router.refresh()} />

      <ErrorNote message={removal.error} />
      <ErrorNote message={access.error} />
      <ErrorNote message={permanents.error} />

      {editing && (
        <EditMemberForm
          key={editing.linkId}
          path={`${path}/${editing.linkId}`}
          member={editing}
          onDone={() => {
            setEditing(null);
            router.refresh();
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      {granting && (
        <form
          className="formulario"
          aria-label={`Acceso al portal para ${granting.fullName}`}
          onSubmit={(event) => {
            event.preventDefault();
            grant(granting, String(new FormData(event.currentTarget).get('email') ?? '').trim());
          }}
        >
          <label className="campo">
            <span>Correo de {granting.fullName}</span>
            <input name="email" type="email" required maxLength={200} autoFocus />
            <small>Con este correo va a entrar al portal para invitar y ver quién entra a la UF.</small>
          </label>
          <button className="boton" disabled={access.pending}>
            {access.pending ? 'Creando…' : 'Crear su acceso'}
          </button>
          <button type="button" className="boton secundario" onClick={() => setGranting(null)}>
            Cancelar
          </button>
        </form>
      )}

      {link && (
        <section className="pila" aria-live="polite" aria-label={`Enlace de activación para ${link.fullName}`}>
          <h3>Enlace de activación para {link.fullName}</h3>
          <p>
            Mandáselo por WhatsApp. Con él elige su contraseña y entra al portal. Sirve una sola vez y vence el{' '}
            {new Date(link.expiresAt).toLocaleString('es-AR', { dateStyle: 'long', timeStyle: 'short', hour12: false })} h.
          </p>
          <CopyableLink url={link.url}>
            <a
              className="boton dorado"
              href={whatsappLink(link.phone, linkMessage('activation', link.fullName, communityName, link.url))}
              target="_blank"
              rel="noreferrer"
            >
              Enviar por WhatsApp a {link.fullName}
            </a>
          </CopyableLink>
        </section>
      )}

      <section className="seccion" aria-labelledby="familia-titulo">
        <h2 id="familia-titulo">Familia</h2>
        {family.length === 0 ? (
          <div className="vacio">
            <strong>Todavía no cargaste a tu familia</strong>
            Sumá a quienes viven con vos. Si les das acceso al portal, pueden invitar y responder a la guardia.
          </div>
        ) : (
          <ul className="invitaciones" aria-label="Familia">
            {family.map(row)}
          </ul>
        )}
      </section>

      <section className="seccion" aria-labelledby="personal-titulo">
        <h2 id="personal-titulo">Personal de la casa</h2>
        {staff.length === 0 ? (
          <div className="vacio">
            <strong>No cargaste personal de la casa</strong>
            Quien trabaja en tu casa todos los días entra sin consulta. No usa el portal.
          </div>
        ) : (
          <ul className="invitaciones" aria-label="Personal de la casa">
            {staff.map(row)}
          </ul>
        )}
      </section>
    </>
  );
}

function AddMemberForm({ path, onAdded }: { path: string; onAdded: () => void }) {
  const id = useId();
  const submit = useSubmit();
  const [kind, setKind] = useState<'cohabitant' | 'employee'>('cohabitant');
  const [added, setAdded] = useState<string | null>(null);

  return (
    <form
      className="invitar"
      aria-labelledby={`${id}-titulo`}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const value = (name: string) => String(data.get(name) ?? '').trim();
        setAdded(null);
        void submit.run(async () => {
          const member = await api<HouseholdMember>('POST', path, {
            fullName: value('fullName'),
            documentNumber: value('documentNumber') || null,
            phone: value('phone') || null,
            kind,
          });
          form.reset();
          setAdded(member.fullName);
          onAdded();
        });
      }}
    >
      <h2 id={`${id}-titulo`}>Sumar a alguien</h2>
      <fieldset className="opciones">
        <legend>Quién es</legend>
        <label>
          <input type="radio" name={`${id}-tipo`} checked={kind === 'cohabitant'} onChange={() => setKind('cohabitant')} />
          Familia
        </label>
        <label>
          <input type="radio" name={`${id}-tipo`} checked={kind === 'employee'} onChange={() => setKind('employee')} />
          Personal de la casa
        </label>
      </fieldset>
      <div className="campo">
        <label htmlFor={`${id}-nombre`}>Nombre y apellido</label>
        <input id={`${id}-nombre`} name="fullName" required maxLength={120} />
      </div>
      <div className="ficha-fila">
        <div className="campo angosto">
          <label htmlFor={`${id}-documento`}>Documento</label>
          <input id={`${id}-documento`} name="documentNumber" inputMode="numeric" maxLength={20} />
          <small>Con el documento, la guardia lo reconoce al leer el DNI.</small>
        </div>
        <div className="campo angosto">
          <label htmlFor={`${id}-telefono`}>Teléfono</label>
          <input id={`${id}-telefono`} name="phone" type="tel" maxLength={40} />
        </div>
      </div>
      <ErrorNote message={submit.error} />
      {added && (
        <p className="aviso exito" role="status">
          {added} ya figura en tu grupo.
        </p>
      )}
      <div className="acciones">
        <button className="boton" disabled={submit.pending}>
          {submit.pending ? 'Sumando…' : 'Sumar al grupo'}
        </button>
      </div>
    </form>
  );
}

/** El titular corrige los datos de alguien de su grupo. Manda solo lo que cambió. */
function EditMemberForm({
  path,
  member,
  onDone,
  onCancel,
}: {
  path: string;
  member: HouseholdMember;
  onDone: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const submit = useSubmit();

  return (
    <form
      className="formulario"
      aria-label={`Corregir los datos de ${member.fullName}`}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const value = (name: string) => String(data.get(name) ?? '').trim() || null;
        const typed: Record<string, string | null> = {
          fullName: value('fullName'),
          phone: value('phone'),
          birthDate: value('birthDate'),
          ...(member.documentNumber ? {} : { documentNumber: value('documentNumber') }),
        };
        const changed = Object.fromEntries(
          Object.entries(typed).filter(([key, v]) => v !== (member[key as keyof HouseholdMember] ?? null)),
        );
        if (Object.keys(changed).length === 0) return onCancel();
        void submit.run(async () => {
          await api('PATCH', path, changed);
          onDone();
        });
      }}
    >
      <h3 className="fila-entera">Corregir los datos de {member.fullName}</h3>
      <label className="campo">
        <span>Nombre y apellido</span>
        <input name="fullName" required maxLength={120} defaultValue={member.fullName} autoFocus />
      </label>
      <label className="campo angosto">
        <span>Documento</span>
        <input
          name="documentNumber"
          inputMode="numeric"
          maxLength={20}
          defaultValue={member.documentNumber ?? ''}
          readOnly={Boolean(member.documentNumber)}
          aria-describedby={`${id}-documento`}
        />
        <small id={`${id}-documento`}>
          {member.documentNumber ? 'Si está mal, lo corrige la administración.' : 'Se carga una sola vez.'}
        </small>
      </label>
      <label className="campo angosto">
        <span>Fecha de nacimiento</span>
        <input name="birthDate" type="date" defaultValue={member.birthDate ?? ''} />
      </label>
      <label className="campo angosto">
        <span>Teléfono</span>
        <input name="phone" type="tel" maxLength={40} defaultValue={member.phone ?? ''} />
      </label>
      <ErrorNote message={submit.error} />
      <div className="acciones fila-entera">
        <button className="boton" disabled={submit.pending}>
          {submit.pending ? 'Guardando…' : 'Guardar cambios'}
        </button>
        <button type="button" className="boton secundario" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
