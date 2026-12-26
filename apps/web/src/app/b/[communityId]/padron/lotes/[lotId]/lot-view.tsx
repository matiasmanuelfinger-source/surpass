'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FacePhoto } from '@/components/face-photo';
import { InsuranceDocuments } from '@/components/insurance-documents';
import { BehaviorNotes, PersonPapers } from '@/components/third-party-file';
import { ConfirmButton, CopyableLink, ErrorNote, HourInput } from '@/components/ui';
import { ApiError, api, useSubmit } from '@/lib/client';
import { KIND_LABEL, STATUS_LABEL, TRADES, TRADE_LABEL, formatDate, formatDayTime, formatTaxId, formatWeight, parseMoney } from '@/lib/labels';
import type { LinkKind, LotDetail, Person, Pet, Resident, Vehicle } from '@/lib/types';
import { linkMessage, whatsappLink } from '@/lib/whatsapp';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

/** En uso (ocupada o libre), dada de baja, o unida a otra UF. */
const lotState = (lot: LotDetail) =>
  lot.mergedIntoCode
    ? `Unida a la UF ${lot.mergedIntoCode}`
    : lot.retiredAt
      ? 'Dada de baja'
      : STATUS_LABEL[lot.status];

/** Enlace con el que un residente elige su contraseña y entra al portal. */
interface PortalLink {
  kind: 'activation' | 'reset';
  fullName: string;
  phone: string | null;
  url: string;
  expiresAt: string;
  /** A qué correo salió solo, si el servidor tiene correo configurado. */
  emailedTo: string | null;
}

export function LotView({
  communityId,
  communityName,
  lot,
  canWrite,
  otherLots,
  canGrantPortal,
}: {
  communityId: string;
  communityName: string;
  lot: LotDetail;
  canWrite: boolean;
  otherLots: { id: string; code: string }[];
  canGrantPortal: boolean;
}) {
  const router = useRouter();
  const base = `/communities/${communityId}`;
  const removal = useSubmit();
  const portal = useSubmit();
  const [granting, setGranting] = useState<Resident | null>(null);
  const [portalLink, setPortalLink] = useState<PortalLink | null>(null);
  const opening = useSubmit();
  const [editing, setEditing] = useState<{ resident: Resident; person: Person } | null>(null);
  const [editingVehicle, setEditingVehicle] = useState<Vehicle | null>(null);
  const [editingPet, setEditingPet] = useState<Pet | null>(null);
  const vehicleRemoval = useSubmit();
  const petRemoval = useSubmit();

  /** La UF muestra lo justo de cada persona: para corregirla se traen todos sus datos. */
  function editPerson(resident: Resident) {
    setEditing(null);
    void opening.run(async () => {
      const person = await api<Person>('GET', `${base}/persons/${resident.personId}`);
      setEditing({ resident, person });
    });
  }

  function removeVehicle(vehicle: Vehicle) {
    setEditingVehicle(null);
    void vehicleRemoval.run(async () => {
      await api('DELETE', `${base}/vehicles/${vehicle.id}`);
      router.refresh();
    });
  }

  function removePet(pet: Pet) {
    setEditingPet(null);
    void petRemoval.run(async () => {
      await api('DELETE', `${base}/lots/${lot.id}/pets/${pet.id}`);
      router.refresh();
    });
  }

  async function activationLink(userId: string, fullName: string, phone: string | null) {
    const result = await api<{ token: string; expiresAt: string; emailedTo?: string | null }>('POST', `${base}/members/${userId}/activation-link`);
    setPortalLink({
      kind: 'activation',
      fullName,
      phone,
      url: `${window.location.origin}/activar?token=${encodeURIComponent(result.token)}`,
      expiresAt: result.expiresAt,
      emailedTo: result.emailedTo ?? null,
    });
  }

  /** Para quien ya tiene su cuenta y se olvidó la contraseña. */
  function passwordResetLink(resident: Resident) {
    setPortalLink(null);
    void portal.run(async () => {
      const result = await api<{ token: string; expiresAt: string; emailedTo?: string | null }>(
        'POST',
        `${base}/members/${resident.portal.userId}/password-reset-link`,
      );
      setPortalLink({
        kind: 'reset',
        fullName: resident.fullName,
        phone: resident.phone,
        url: `${window.location.origin}/cambiar-clave?token=${encodeURIComponent(result.token)}`,
        expiresAt: result.expiresAt,
        emailedTo: result.emailedTo ?? null,
      });
    });
  }

  /** Crea la cuenta del residente y, si todavía no tiene contraseña, el enlace para que la elija. */
  function grantPortal(resident: Resident, email: string) {
    setPortalLink(null);
    void portal.run(async () => {
      const granted = await api<{ userId: string; activated: boolean }>('POST', `${base}/members/residents`, {
        personId: resident.personId,
        email,
      });
      setGranting(null);
      if (!granted.activated) await activationLink(granted.userId, resident.fullName, resident.phone);
      router.refresh();
    });
  }

  function newActivationLink(resident: Resident) {
    setPortalLink(null);
    void portal.run(() => activationLink(resident.portal.userId as string, resident.fullName, resident.phone));
  }

  // Lo que muestra la ficha; la regla de quién rige la aplica la API (`current`).
  const rented = lot.residents.some((r) => r.kind === 'tenant' && !r.householdOf && r.current);
  const owners = new Set(lot.residents.filter((r) => r.kind === 'owner').map((r) => r.fullName));
  const isOwnerSide = (r: Resident) => r.kind === 'owner' || (r.householdOf !== null && owners.has(r.householdOf));

  function removeResident(linkId: string) {
    void removal.run(async () => {
      await api('DELETE', `${base}/lots/${lot.id}/residents/${linkId}`);
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>UF {lot.code}</h1>
          <p>
            {[lot.block, lotState(lot)].filter(Boolean).join(', ')}
            {lot.notes ? `. ${lot.notes}` : ''}
          </p>
          {lot.curfewTime && <span className="etiqueta dorada">Toque de queda de sus visitas {lot.curfewTime}</span>}
          {lot.areaM2 !== null && <span className="etiqueta">{formatWeight(lot.areaM2)} m²</span>}
        </div>
      </div>

      {lot.retiredAt && lot.mergedInto && (
        <p className="aviso" role="note">
          Esta UF se unió a la{' '}
          <Link href={`/b/${communityId}/padron/lotes/${lot.mergedInto}`}>UF {lot.mergedIntoCode}</Link> el{' '}
          {formatDayTime(lot.retiredAt)}. Su gente, sus vehículos y su saldo pasaron a esa UF; lo ya registrado la
          sigue nombrando.
        </p>
      )}
      {lot.retiredAt && !lot.mergedInto && (
        <p className="aviso" role="note">
          Esta UF está dada de baja desde el {formatDayTime(lot.retiredAt)}: {lot.retiredReason}. No se le
          puede cargar gente, vehículos, expensas ni actas, y el puesto no la ofrece.
        </p>
      )}

      {canWrite && <LotDataForm communityId={communityId} lot={lot} />}

      <section className="seccion">
        <h2>Personas</h2>
        <div className="pila">
          {lot.residents.length === 0 ? (
            <div className="vacio">
              <strong>Esta UF no tiene personas vinculadas</strong>
              {canWrite && !lot.retiredAt ? 'Agregá al propietario con el formulario de abajo.' : null}
            </div>
          ) : (
            <div className="tabla-caja">
              <table>
                <thead>
                  <tr>
                    <th>Nombre</th>
                    <th>Documento</th>
                    <th>Vínculo</th>
                    <th>Vigencia</th>
                    {canGrantPortal && <th>Portal del propietario</th>}
                    {canWrite && <th className="fin">Acciones</th>}
                  </tr>
                </thead>
                <tbody>
                  {lot.residents.map((r) => (
                    <tr key={r.linkId}>
                      <td>{r.fullName}</td>
                      <td>{r.documentNumber ?? <span className="apagado">Sin documento</span>}</td>
                      <td>
                        {KIND_LABEL[r.kind]}
                        {r.householdOf && <span className="apagado bloque">Grupo de {r.householdOf}</span>}
                        {r.curfewTime && <span className="etiqueta dorada">Toque de queda {r.curfewTime}</span>}
                      </td>
                      <td>
                        {r.validUntil
                          ? `${r.validFrom ? `Del ${formatDate(r.validFrom)} al` : 'Hasta el'} ${formatDate(r.validUntil)}`
                          : r.validFrom
                            ? `Desde el ${formatDate(r.validFrom)}`
                            : ''}
                        {!r.current && (
                          <span className="bloque">
                            <span className="etiqueta">{rented && isOwnerSide(r) ? 'No figura: la UF está alquilada' : 'No rige hoy'}</span>
                          </span>
                        )}
                      </td>
                      {canGrantPortal && (
                        <td>
                          {!r.portal.eligible ? (
                            <span className="apagado">No corresponde</span>
                          ) : r.portal.state === 'active' ? (
                            <span className="pila" style={{ gap: '0.375rem', alignItems: 'flex-start' }}>
                              <span className="etiqueta verde">Con acceso</span>
                              <button
                                type="button"
                                className="boton chico secundario"
                                disabled={portal.pending}
                                aria-label={`Generar enlace para cambiar la contraseña de ${r.fullName}`}
                                onClick={() => passwordResetLink(r)}
                              >
                                Enlace para cambiar la contraseña
                              </button>
                            </span>
                          ) : r.portal.state === 'pending' ? (
                            <span className="pila" style={{ gap: '0.375rem', alignItems: 'flex-start' }}>
                              <span className="etiqueta dorada">Sin activar</span>
                              <button
                                type="button"
                                className="boton chico secundario"
                                disabled={portal.pending}
                                aria-label={`Generar enlace de activación para ${r.fullName}`}
                                onClick={() => newActivationLink(r)}
                              >
                                Generar enlace de activación
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="boton chico secundario"
                              disabled={portal.pending}
                              aria-label={`Dar acceso al portal a ${r.fullName}`}
                              onClick={() => {
                                setPortalLink(null);
                                setGranting(r);
                              }}
                            >
                              Dar acceso al portal
                            </button>
                          )}
                        </td>
                      )}
                      {canWrite && (
                        <td className="fin">
                          <span className="acciones al-fin">
                            <button
                              type="button"
                              className="boton chico secundario"
                              disabled={opening.pending}
                              onClick={() => editPerson(r)}
                            >
                              Corregir datos
                            </button>
                            <ConfirmButton
                              label="Quitar de la UF"
                              confirmLabel={`Sí, quitar a ${r.fullName}`}
                              disabled={removal.pending}
                              onConfirm={() => {
                                setEditing(null);
                                removeResident(r.linkId);
                              }}
                            />
                          </span>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ErrorNote message={removal.error} />
          <ErrorNote message={opening.error} />
          {editing && (
            <PersonEditForm
              key={editing.resident.linkId}
              communityId={communityId}
              lot={lot}
              resident={editing.resident}
              person={editing.person}
              onDone={() => setEditing(null)}
            />
          )}
          {editing && (
            <MergePerson
              key={`unir-${editing.person.id}`}
              communityId={communityId}
              person={editing.person}
              onDone={() => setEditing(null)}
            />
          )}
          {editing && (
            <div className="ficha">
              <FacePhoto key={editing.person.id} communityId={communityId} person={editing.person} canWrite={canWrite} />
            </div>
          )}
          {editing && (editing.resident.kind === 'employee' || editing.resident.kind === 'provider') && (
            <div className="ficha">
              <InsuranceDocuments
                key={editing.person.id}
                communityId={communityId}
                path={`persons/${editing.person.id}/insurance-documents`}
                who={editing.person.fullName}
                canUpload
              />
            </div>
          )}
          {editing && (editing.resident.kind === 'employee' || editing.resident.kind === 'provider') && (
            <div className="ficha">
              <PersonPapers
                key={`papeles-${editing.person.id}`}
                communityId={communityId}
                personId={editing.person.id}
                who={editing.person.fullName}
                canUpload
              />
            </div>
          )}
          {editing && (editing.resident.kind === 'employee' || editing.resident.kind === 'provider') && (
            <div className="ficha">
              <BehaviorNotes
                key={`notas-${editing.person.id}`}
                communityId={communityId}
                personId={editing.person.id}
                who={editing.person.fullName}
              />
            </div>
          )}
          {granting && (
            <form
              className="formulario"
              aria-label={`Acceso al portal para ${granting.fullName}`}
              onSubmit={(event) => {
                event.preventDefault();
                grantPortal(granting, text(new FormData(event.currentTarget), 'email'));
              }}
            >
              <label className="campo">
                <span>Correo de {granting.fullName}</span>
                <input name="email" type="email" required maxLength={200} defaultValue={granting.email ?? ''} autoFocus />
                <small>Con este correo va a ingresar al portal para invitar y ver los movimientos de su UF.</small>
              </label>
              <button className="boton" disabled={portal.pending}>
                {portal.pending ? 'Creando…' : 'Crear su acceso'}
              </button>
              <button type="button" className="boton secundario" onClick={() => setGranting(null)}>
                Cancelar
              </button>
            </form>
          )}
          <ErrorNote message={portal.error} />
          {portalLink && (
            <section
              className="pila"
              aria-live="polite"
              aria-label={
                portalLink.kind === 'activation'
                  ? 'Enlace de activación'
                  : `Enlace para cambiar la contraseña de ${portalLink.fullName}`
              }
            >
              <h3>
                {portalLink.kind === 'activation'
                  ? `Enlace de activación para ${portalLink.fullName}`
                  : `Enlace para cambiar la contraseña de ${portalLink.fullName}`}
              </h3>
              <p>
                {portalLink.kind === 'activation'
                  ? 'Enviale este enlace por WhatsApp o por correo. Con él elige su contraseña y entra al portal.'
                  : 'Enviale este enlace por WhatsApp o por correo. Con él elige una contraseña nueva. Hasta que lo use, su contraseña actual sigue sirviendo.'}{' '}
                Sirve una sola vez y vence el{' '}
                {new Date(portalLink.expiresAt).toLocaleString('es-AR', { dateStyle: 'long', timeStyle: 'short', hour12: false })}{' '}
                h.
              </p>
              {portalLink.emailedTo && (
                <p className="aviso exito" role="status">
                  Ya se lo mandamos por correo a {portalLink.emailedTo}. Si no le llega, mandáselo por WhatsApp.
                </p>
              )}
              <CopyableLink url={portalLink.url}>
                <a
                  className="boton dorado"
                  href={whatsappLink(portalLink.phone, linkMessage(portalLink.kind, portalLink.fullName, communityName, portalLink.url))}
                  target="_blank"
                  rel="noreferrer"
                >
                  Enviar por WhatsApp a {portalLink.fullName}
                </a>
              </CopyableLink>
            </section>
          )}
          {canWrite && !lot.retiredAt && <AddResidentForm communityId={communityId} lotId={lot.id} />}
        </div>
      </section>

      <div className="dos-columnas">
        <section className="seccion">
          <h2>Vehículos</h2>
          <div className="pila">
            {lot.vehicles.length === 0 ? (
              <p className="apagado">Sin vehículos cargados.</p>
            ) : (
              <div className="tabla-caja">
                <table>
                  <tbody>
                    {lot.vehicles.map((v) => (
                      <tr key={v.id}>
                        <td>
                          <span className="patente">{v.plate}</span>
                        </td>
                        <td>{[v.brand, v.model, v.color].filter(Boolean).join(' ')}</td>
                        {canWrite && (
                          <td className="fin">
                            <span className="acciones al-fin">
                              <button type="button" className="boton chico secundario" onClick={() => setEditingVehicle(v)}>
                                Corregir
                              </button>
                              <ConfirmButton
                                label="Quitar"
                                confirmLabel={`Sí, quitar ${v.plate}`}
                                disabled={vehicleRemoval.pending}
                                onConfirm={() => removeVehicle(v)}
                              />
                            </span>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <ErrorNote message={vehicleRemoval.error} />
            {editingVehicle && (
              <VehicleEditForm
                key={editingVehicle.id}
                communityId={communityId}
                vehicle={editingVehicle}
                onDone={() => setEditingVehicle(null)}
              />
            )}
            {canWrite && !lot.retiredAt && <AddVehicleForm communityId={communityId} lotId={lot.id} />}
          </div>
        </section>

        <section className="seccion">
          <h2>Mascotas</h2>
          <div className="pila">
            {lot.pets.length === 0 ? (
              <p className="apagado">Sin mascotas cargadas.</p>
            ) : (
              <div className="tabla-caja">
                <table>
                  <tbody>
                    {lot.pets.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td>{[p.species, p.notes].filter(Boolean).join('. ')}</td>
                        {canWrite && (
                          <td className="fin">
                            <span className="acciones al-fin">
                              <button type="button" className="boton chico secundario" onClick={() => setEditingPet(p)}>
                                Corregir
                              </button>
                              <ConfirmButton
                                label="Quitar"
                                confirmLabel={`Sí, quitar a ${p.name}`}
                                disabled={petRemoval.pending}
                                onConfirm={() => removePet(p)}
                              />
                            </span>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <ErrorNote message={petRemoval.error} />
            {editingPet && (
              <PetEditForm
                key={editingPet.id}
                communityId={communityId}
                lotId={lot.id}
                pet={editingPet}
                onDone={() => setEditingPet(null)}
              />
            )}
            {canWrite && !lot.retiredAt && <AddPetForm communityId={communityId} lotId={lot.id} />}
          </div>
        </section>
      </div>

      {canWrite && !lot.retiredAt && otherLots.length > 0 && (
        <MergeLot communityId={communityId} lot={lot} otherLots={otherLots} />
      )}
      {canWrite && !lot.mergedInto && <RetireLot communityId={communityId} lot={lot} />}
    </>
  );
}

/**
 * Unir otra UF a esta, cuando alguien compra la de al lado y las junta. La API dice si se puede
 * (sin alquiler, sin obra ni evento por venir, sin actas ni pagos por revisar) y hace el pase.
 */
function MergeLot({
  communityId,
  lot,
  otherLots,
}: {
  communityId: string;
  lot: LotDetail;
  otherLots: { id: string; code: string }[];
}) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const [absorbedId, setAbsorbedId] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const absorbed = otherLots.find((l) => l.id === absorbedId);
  return (
    <section className="seccion" aria-labelledby="uf-unir">
      <h2 id="uf-unir">Unir otra UF a esta</h2>
      <p className="apagado">
        Cuando se juntan dos UF. Esta se lleva la gente con su grupo familiar, los vehículos, las mascotas, las
        invitaciones vigentes, el saldo de expensas y el coeficiente. La otra queda dada de baja, unida a esta, con su
        historia.
      </p>
      {done && (
        <p className="aviso exito" role="status">
          {done}
        </p>
      )}
      <div className="formulario" role="group" aria-label="Unir otra UF a esta">
        <label className="campo angosto">
          <span>UF que se suma</span>
          <select value={absorbedId} onChange={(e) => setAbsorbedId(e.target.value)}>
            <option value="">Elegí una UF</option>
            {otherLots.map((l) => (
              <option key={l.id} value={l.id}>
                UF {l.code}
              </option>
            ))}
          </select>
        </label>
        <ConfirmButton
          label={`Unir a la UF ${lot.code}`}
          confirmLabel={absorbed ? `Sí, unir la UF ${absorbed.code} a la UF ${lot.code}` : 'Elegí una UF'}
          disabled={pending || !absorbed}
          onConfirm={() =>
            void run(async () => {
              if (!absorbed) return;
              setDone(null);
              await api('POST', `/communities/${communityId}/lots/${lot.id}/merge`, { absorbedId: absorbed.id });
              setDone(`La UF ${absorbed.code} se unió a la UF ${lot.code}.`);
              setAbsorbedId('');
              router.refresh();
            })
          }
        />
      </div>
      <ErrorNote message={error} />
    </section>
  );
}

/**
 * Dar de baja la UF entera, con motivo, o reactivarla. La API dice si se puede: sin nadie vigente,
 * sin saldo de expensas y sin obra en curso.
 */
function RetireLot({ communityId, lot }: { communityId: string; lot: LotDetail }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const [reason, setReason] = useState('');
  const path = `/communities/${communityId}/lots/${lot.id}`;

  if (lot.retiredAt) {
    return (
      <section className="seccion" aria-labelledby="uf-baja">
        <h2 id="uf-baja">Reactivar la UF</h2>
        <p className="apagado">Vuelve a figurar en el padrón y en el puesto, y se le puede cargar gente de nuevo.</p>
        <div className="acciones">
          <button
            type="button"
            className="boton secundario"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await api('POST', `${path}/reactivate`);
                router.refresh();
              })
            }
          >
            {pending ? 'Reactivando…' : 'Reactivar la UF'}
          </button>
        </div>
        <ErrorNote message={error} />
      </section>
    );
  }

  return (
    <section className="seccion" aria-labelledby="uf-baja">
      <h2 id="uf-baja">Dar de baja la UF</h2>
      <p className="apagado">
        Para una UF que se cargó por error o deja de existir. Si se juntó con otra, uníla desde la que queda. No se
        borra: queda en la historia con su motivo y se puede reactivar. Antes hay que quitar a las personas vigentes, dejar el saldo de expensas en cero y dar por
        terminada la obra, si tiene.
      </p>
      <div className="formulario" role="group" aria-label="Dar de baja la UF">
        <label className="campo">
          <span>Motivo</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </label>
        <ConfirmButton
          label="Dar de baja la UF"
          confirmLabel={`Sí, dar de baja la UF ${lot.code}`}
          disabled={pending}
          onConfirm={() =>
            void run(async () => {
              await api('POST', `${path}/retire`, { reason });
              router.refresh();
            })
          }
        />
      </div>
      <ErrorNote message={error} />
    </section>
  );
}

function LotDataForm({ communityId, lot }: { communityId: string; lot: LotDetail }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const [saved, setSaved] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaved(false);
    // Solo viaja lo que cambió, así la auditoría dice qué se tocó.
    const now = {
      code: text(data, 'code'),
      block: text(data, 'block'),
      status: String(data.get('status')),
      notes: text(data, 'notes'),
      curfewTime: text(data, 'curfewTime'),
    };
    const before = {
      code: lot.code,
      block: lot.block ?? '',
      status: lot.status,
      notes: lot.notes ?? '',
      curfewTime: lot.curfewTime ?? '',
    };
    const changes: Record<string, unknown> = Object.fromEntries(
      (Object.keys(now) as (keyof typeof now)[]).filter((key) => now[key] !== before[key]).map((key) => [key, now[key]]),
    );
    const area = parseMoney(text(data, 'areaM2'));
    if (area !== lot.areaM2) changes.areaM2 = area;
    void run(async () => {
      if (area !== null && !Number.isFinite(area)) throw new ApiError(400, 'Escribí la superficie en m², como 1.200 o 850,5.', null);
      if (Object.keys(changes).length === 0) throw new ApiError(400, 'No cambiaste ningún dato.', null);
      await api('PATCH', `/communities/${communityId}/lots/${lot.id}`, changes);
      setSaved(true);
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label="Datos de la UF">
      <label className="campo angosto">
        <span>Número de UF</span>
        <input name="code" defaultValue={lot.code} maxLength={40} required />
      </label>
      <label className="campo angosto">
        <span>Manzana</span>
        <input name="block" defaultValue={lot.block ?? ''} maxLength={40} />
      </label>
      <label className="campo angosto">
        <span>Estado</span>
        <select name="status" defaultValue={lot.status}>
          <option value="occupied">Ocupada</option>
          <option value="vacant">Desocupada</option>
          <option value="under_construction">En obra</option>
        </select>
      </label>
      <label className="campo">
        <span>Notas</span>
        <input name="notes" defaultValue={lot.notes ?? ''} maxLength={500} />
      </label>
      <label className="campo angosto">
        <span>Toque de queda de sus visitas</span>
        <HourInput name="curfewTime" defaultValue={lot.curfewTime ?? ''} aria-describedby="toque-de-la-uf" />
        <small id="toque-de-la-uf">Vacío: rige la del barrio. Nunca para quienes viven en la UF.</small>
      </label>
      <label className="campo angosto">
        <span>Superficie en m²</span>
        <input
          name="areaM2"
          inputMode="decimal"
          defaultValue={lot.areaM2 === null ? '' : formatWeight(lot.areaM2)}
          aria-describedby="superficie-de-la-uf"
        />
        <small id="superficie-de-la-uf">Para las votaciones por superficie. Vacío si no se usa.</small>
      </label>
      <button className="boton secundario" disabled={pending}>
        {pending ? 'Guardando…' : 'Guardar cambios'}
      </button>
      {saved && (
        <span className="etiqueta verde" role="status">
          Cambios guardados
        </span>
      )}
      <ErrorNote message={error} />
    </form>
  );
}

/**
 * Corrige los datos de una persona y, si no es propietaria, la vigencia de su vínculo con este
 * UF. Solo viaja lo que cambió, así la auditoría dice qué se tocó.
 */
function PersonEditForm({
  communityId,
  lot,
  resident,
  person,
  onDone,
}: {
  communityId: string;
  lot: LotDetail;
  resident: Resident;
  person: Person;
  onDone: () => void;
}) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const base = `/communities/${communityId}`;
  const hasDates = resident.kind !== 'owner';
  // Convivientes y personal de la casa pueden estar en el grupo de un titular vigente de la UF.
  const inGroup = resident.kind === 'cohabitant' || resident.kind === 'employee';
  const heads = lot.residents.filter((r) => (r.kind === 'owner' || r.kind === 'tenant') && r.current);
  // Un residente nunca tiene toque de queda: solo quien trabaja en la UF.
  const mayHaveCurfew = resident.kind === 'employee' || resident.kind === 'provider';
  const otherLots = person.lots.filter((l) => l.lotId !== lot.id).map((l) => l.code);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const typed = {
      fullName: text(data, 'fullName'),
      documentNumber: text(data, 'documentNumber') || null,
      birthDate: text(data, 'birthDate') || null,
      phone: text(data, 'phone') || null,
      email: text(data, 'email') || null,
      ...(mayHaveCurfew
        ? {
            curfewTime: text(data, 'curfewTime') || null,
            trade: text(data, 'trade') || null,
            company: text(data, 'company') || null,
            taxId: text(data, 'taxId').replace(/\D/g, '') || null,
          }
        : {}),
    };
    const changed = Object.fromEntries(
      (Object.keys(typed) as (keyof typeof typed)[])
        .filter((k) => typed[k] !== (person[k as keyof Person] ?? null))
        .map((k) => [k, typed[k]]),
    );
    const dates = { validFrom: text(data, 'validFrom') || null, validUntil: text(data, 'validUntil') || null };
    const datesChanged = hasDates && (dates.validFrom !== resident.validFrom || dates.validUntil !== resident.validUntil);
    const headLinkId = text(data, 'household') || null;
    const groupChanged = inGroup && headLinkId !== resident.householdLinkId;
    void run(async () => {
      if (Object.keys(changed).length > 0) await api('PATCH', `${base}/persons/${person.id}`, changed);
      if (datesChanged) await api('PATCH', `${base}/lots/${lot.id}/residents/${resident.linkId}`, dates);
      if (groupChanged) await api('PUT', `${base}/lots/${lot.id}/residents/${resident.linkId}/household`, { headLinkId });
      onDone();
      router.refresh();
    });
  }

  function remove() {
    void run(async () => {
      await api('DELETE', `${base}/persons/${person.id}`);
      onDone();
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label={`Corregir los datos de ${person.fullName}`}>
      <h3 className="fila-entera">Corregir los datos de {person.fullName}</h3>
      {otherLots.length > 0 && (
        <p className="aviso nota fila-entera">
          También figura en {otherLots.length === 1 ? `la UF ${otherLots[0]}` : `las UF ${otherLots.join(', ')}`}: sus
          datos cambian en todos.{hasDates ? ' La vigencia cambia solo en esta UF.' : ''}
        </p>
      )}
      <label className="campo">
        <span>Nombre y apellido</span>
        <input name="fullName" required maxLength={120} defaultValue={person.fullName} autoFocus />
      </label>
      <label className="campo angosto">
        <span>Documento</span>
        <input name="documentNumber" inputMode="numeric" maxLength={20} defaultValue={person.documentNumber ?? ''} />
      </label>
      <label className="campo angosto">
        <span>Fecha de nacimiento</span>
        <input name="birthDate" type="date" defaultValue={person.birthDate ?? ''} />
      </label>
      <label className="campo angosto">
        <span>Teléfono</span>
        <input name="phone" type="tel" maxLength={40} defaultValue={person.phone ?? ''} />
      </label>
      <label className="campo">
        <span>Correo</span>
        <input name="email" type="email" maxLength={254} defaultValue={person.email ?? ''} />
      </label>
      {mayHaveCurfew && (
        <label className="campo angosto">
          <span>Toque de queda propio</span>
          <input
            name="curfewTime"
            inputMode="numeric"
            placeholder="18:00"
            maxLength={5}
            pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
            title="Escribí la hora como 18:00"
            defaultValue={person.curfewTime ?? ''}
            aria-describedby="toque-propio"
          />
          <small id="toque-propio">Vacío: rige la del barrio.</small>
        </label>
      )}
      {mayHaveCurfew && (
        <>
          <label className="campo">
            <span>Tarea</span>
            <select name="trade" defaultValue={person.trade ?? ''}>
              <option value="">Sin indicar</option>
              {TRADES.map((t) => (
                <option key={t} value={t}>
                  {TRADE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="campo">
            <span>Empresa</span>
            <input name="company" maxLength={120} defaultValue={person.company ?? ''} />
          </label>
          <label className="campo angosto">
            <span>CUIT</span>
            <input
              name="taxId"
              inputMode="numeric"
              maxLength={13}
              placeholder="20-12345678-9"
              defaultValue={person.taxId ? formatTaxId(person.taxId) : ''}
            />
          </label>
        </>
      )}
      {inGroup && (
        <label className="campo">
          <span>Grupo familiar</span>
          <select name="household" defaultValue={resident.householdLinkId ?? ''}>
            <option value="">Sin grupo</option>
            {heads.map((h) => (
              <option key={h.linkId} value={h.linkId}>
                De {h.fullName} ({KIND_LABEL[h.kind].toLowerCase()})
              </option>
            ))}
            {resident.householdLinkId && !heads.some((h) => h.linkId === resident.householdLinkId) && (
              <option value={resident.householdLinkId}>De {resident.householdOf} (ya no rige)</option>
            )}
          </select>
          <small>El titular lo ve en su portal. El grupo de un inquilino dura lo que su contrato.</small>
        </label>
      )}
      {hasDates && (
        <>
          <label className="campo angosto">
            <span>Vigente desde</span>
            <input name="validFrom" type="date" defaultValue={resident.validFrom ?? ''} />
          </label>
          <label className="campo angosto">
            <span>{resident.kind === 'tenant' ? 'Fin del alquiler' : 'Vigente hasta'}</span>
            <input name="validUntil" type="date" required={resident.kind === 'tenant'} defaultValue={resident.validUntil ?? ''} />
          </label>
        </>
      )}
      <div className="acciones fila-entera">
        <button className="boton" disabled={pending}>
          {pending ? 'Guardando…' : 'Guardar cambios'}
        </button>
        <button type="button" className="boton secundario" onClick={onDone}>
          Cancelar
        </button>
      </div>
      <ErrorNote message={error} />
      <div className="borrar fila-entera">
        <p>
          Si se cargó por error, podés borrarla del padrón. Si se mudó o dejó de trabajar en la UF, quitala del lote:
          así queda su historia.
        </p>
        <ConfirmButton
          label="Borrar del padrón"
          confirmLabel={`Sí, borrar a ${person.fullName}`}
          disabled={pending}
          onConfirm={remove}
        />
      </div>
    </form>
  );
}

/**
 * Unir una persona cargada dos veces: se busca la duplicada y se la une a esta, que se queda con
 * sus UF, vehículos, foto, cuenta y los datos que le faltaban. La historia de la duplicada queda.
 */
function MergePerson({ communityId, person, onDone }: { communityId: string; person: Person; onDone: () => void }) {
  const router = useRouter();
  const search = useSubmit();
  const merging = useSubmit();
  const [term, setTerm] = useState('');
  const [found, setFound] = useState<Person[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const base = `/communities/${communityId}`;

  function find(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search.run(async () => {
      const list = await api<Person[]>('GET', `${base}/persons?search=${encodeURIComponent(term.trim())}`);
      setFound(list.filter((p) => p.id !== person.id));
    });
  }

  function merge(duplicate: Person) {
    void merging.run(async () => {
      await api('POST', `${base}/persons/${person.id}/merge`, { duplicateId: duplicate.id });
      setNotice(`Uniste a ${duplicate.fullName} con ${person.fullName}.`);
      setFound(null);
      setTerm('');
      router.refresh();
    });
  }

  return (
    <div className="ficha unir-personas">
      <h3>¿Está cargada dos veces?</h3>
      <p className="apagado">
        Buscá la otra ficha y unila a esta: {person.fullName} se queda con sus UF, vehículos, foto, cuenta del portal y
        los datos que le falten. Lo que ya registró la guardia no cambia.
      </p>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}{' '}
          <button type="button" className="boton chico secundario" onClick={onDone}>
            Listo
          </button>
        </p>
      )}
      <form className="ficha-fila" role="search" aria-label="Buscar la ficha duplicada" onSubmit={find}>
        <label className="campo">
          <span>Nombre o documento de la otra ficha</span>
          <input value={term} onChange={(e) => setTerm(e.target.value)} minLength={2} required />
        </label>
        <button className="boton secundario" disabled={search.pending}>
          {search.pending ? 'Buscando…' : 'Buscar'}
        </button>
      </form>
      <ErrorNote message={search.error ?? merging.error} />
      {found && found.length === 0 && <p className="apagado">No hay otra ficha con ese nombre o documento.</p>}
      {found && found.length > 0 && (
        <ul className="lista-simple" aria-label="Fichas encontradas">
          {found.map((p) => (
            <li key={p.id}>
              <span>
                <strong>{p.fullName}</strong>
                {p.documentNumber ? ` · DNI ${p.documentNumber}` : ' · Sin documento'}
                {p.lots.length > 0 ? ` · UF ${p.lots.map((l) => l.code).join(', ')}` : ''}
              </span>
              <ConfirmButton
                label="Unir a esta"
                confirmLabel={`Sí, unir a ${p.fullName} con ${person.fullName}`}
                disabled={merging.pending}
                onConfirm={() => merge(p)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function VehicleEditForm({ communityId, vehicle, onDone }: { communityId: string; vehicle: Vehicle; onDone: () => void }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const brandAndModel = [vehicle.brand, vehicle.model].filter(Boolean).join(' ');

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const changed: Record<string, string | null> = {};
    if (text(data, 'plate') !== vehicle.plate) changed.plate = text(data, 'plate');
    // Marca y modelo se cargan juntos: al corregirlos quedan en un solo dato.
    if (text(data, 'brand') !== brandAndModel) Object.assign(changed, { brand: text(data, 'brand') || null, model: null });
    if (text(data, 'color') !== (vehicle.color ?? '')) changed.color = text(data, 'color') || null;
    void run(async () => {
      if (Object.keys(changed).length > 0) await api('PATCH', `/communities/${communityId}/vehicles/${vehicle.id}`, changed);
      onDone();
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label={`Corregir el vehículo ${vehicle.plate}`}>
      <label className="campo angosto">
        <span>Patente</span>
        <input name="plate" required maxLength={12} defaultValue={vehicle.plate} style={{ textTransform: 'uppercase' }} autoFocus />
      </label>
      <label className="campo angosto">
        <span>Marca y modelo</span>
        <input name="brand" maxLength={40} defaultValue={brandAndModel} />
      </label>
      <label className="campo angosto">
        <span>Color</span>
        <input name="color" maxLength={40} defaultValue={vehicle.color ?? ''} />
      </label>
      <button className="boton" disabled={pending}>
        {pending ? 'Guardando…' : 'Guardar cambios'}
      </button>
      <button type="button" className="boton secundario" onClick={onDone}>
        Cancelar
      </button>
      <ErrorNote message={error} />
    </form>
  );
}

function PetEditForm({
  communityId,
  lotId,
  pet,
  onDone,
}: {
  communityId: string;
  lotId: string;
  pet: Pet;
  onDone: () => void;
}) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const changed: Record<string, string | null> = {};
    if (text(data, 'name') !== pet.name) changed.name = text(data, 'name');
    if (text(data, 'species') !== (pet.species ?? '')) changed.species = text(data, 'species') || null;
    if (text(data, 'notes') !== (pet.notes ?? '')) changed.notes = text(data, 'notes') || null;
    void run(async () => {
      if (Object.keys(changed).length > 0) await api('PATCH', `/communities/${communityId}/lots/${lotId}/pets/${pet.id}`, changed);
      onDone();
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label={`Corregir la mascota ${pet.name}`}>
      <label className="campo angosto">
        <span>Nombre</span>
        <input name="name" required maxLength={60} defaultValue={pet.name} autoFocus />
      </label>
      <label className="campo angosto">
        <span>Especie o raza</span>
        <input name="species" maxLength={40} defaultValue={pet.species ?? ''} />
      </label>
      <label className="campo">
        <span>Notas</span>
        <input name="notes" maxLength={300} defaultValue={pet.notes ?? ''} />
      </label>
      <button className="boton" disabled={pending}>
        {pending ? 'Guardando…' : 'Guardar cambios'}
      </button>
      <button type="button" className="boton secundario" onClick={onDone}>
        Cancelar
      </button>
      <ErrorNote message={error} />
    </form>
  );
}

function AddResidentForm({ communityId, lotId }: { communityId: string; lotId: string }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();
  const [kind, setKind] = useState<LinkKind>('owner');
  const [note, setNote] = useState<string | null>(null);
  const base = `/communities/${communityId}`;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const documentNumber = text(data, 'documentNumber');
    setNote(null);
    void run(async () => {
      let personId: string;
      try {
        const person = await api<Person>('POST', `${base}/persons`, {
          fullName: text(data, 'fullName'),
          documentNumber: documentNumber || null,
          phone: text(data, 'phone') || null,
        });
        personId = person.id;
      } catch (err) {
        // El documento ya está en el padrón: se vincula a esa persona en lugar de duplicarla.
        if (!(err instanceof ApiError) || err.status !== 409 || !documentNumber) throw err;
        const found = await api<Person[]>('GET', `${base}/persons?search=${encodeURIComponent(documentNumber)}`);
        const digits = documentNumber.replace(/[\s.\-]/g, '').toUpperCase();
        const existing = found.find((p) => p.documentNumber === digits);
        if (!existing) throw err;
        personId = existing.id;
        setNote(`Ese documento ya estaba en el padrón como ${existing.fullName}. Se vinculó a esa persona.`);
      }
      await api('POST', `${base}/lots/${lotId}/residents`, {
        personId,
        kind,
        validUntil: text(data, 'validUntil') || null,
      });
      form.reset();
      setKind('owner');
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label="Agregar persona">
      <label className="campo">
        <span>Nombre y apellido</span>
        <input name="fullName" required maxLength={120} />
      </label>
      <label className="campo angosto">
        <span>Documento</span>
        <input name="documentNumber" inputMode="numeric" maxLength={20} />
      </label>
      <label className="campo angosto">
        <span>Teléfono</span>
        <input name="phone" type="tel" maxLength={40} />
      </label>
      <label className="campo angosto">
        <span>Vínculo</span>
        <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as LinkKind)}>
          {(Object.keys(KIND_LABEL) as LinkKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      {kind !== 'owner' && (
        <label className="campo angosto">
          <span>{kind === 'tenant' ? 'Fin del alquiler' : 'Vigente hasta'}</span>
          <input name="validUntil" type="date" required={kind === 'tenant'} />
        </label>
      )}
      <button className="boton" disabled={pending}>
        {pending ? 'Agregando…' : 'Agregar persona'}
      </button>
      {note && (
        <p className="aviso nota" role="status" style={{ flexBasis: '100%' }}>
          {note}
        </p>
      )}
      <ErrorNote message={error} />
    </form>
  );
}

function AddVehicleForm({ communityId, lotId }: { communityId: string; lotId: string }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      await api('POST', `/communities/${communityId}/vehicles`, {
        lotId,
        plate: text(data, 'plate'),
        brand: text(data, 'brand'),
        color: text(data, 'color'),
      });
      form.reset();
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label="Agregar vehículo">
      <label className="campo angosto">
        <span>Patente</span>
        <input name="plate" required maxLength={12} style={{ textTransform: 'uppercase' }} />
      </label>
      <label className="campo angosto">
        <span>Marca y modelo</span>
        <input name="brand" maxLength={40} />
      </label>
      <label className="campo angosto">
        <span>Color</span>
        <input name="color" maxLength={40} />
      </label>
      <button className="boton secundario" disabled={pending}>
        {pending ? 'Agregando…' : 'Agregar vehículo'}
      </button>
      <ErrorNote message={error} />
    </form>
  );
}

function AddPetForm({ communityId, lotId }: { communityId: string; lotId: string }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      await api('POST', `/communities/${communityId}/lots/${lotId}/pets`, {
        name: text(data, 'name'),
        species: text(data, 'species'),
      });
      form.reset();
      router.refresh();
    });
  }

  return (
    <form className="formulario" onSubmit={submit} aria-label="Agregar mascota">
      <label className="campo angosto">
        <span>Nombre</span>
        <input name="name" required maxLength={60} />
      </label>
      <label className="campo angosto">
        <span>Especie o raza</span>
        <input name="species" maxLength={40} />
      </label>
      <button className="boton secundario" disabled={pending}>
        {pending ? 'Agregando…' : 'Agregar mascota'}
      </button>
      <ErrorNote message={error} />
    </form>
  );
}
