'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorNote, HourInput } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import {
  AUTHORIZATION_CATEGORY_LABEL,
  AUTHORIZATION_STATE_LABEL,
  describeValidity,
  formatDayTime,
  formatDocument,
  formatTime,
} from '@/lib/labels';
import type { CommunityAuthorization } from '@/lib/types';

const LIVE: CommunityAuthorization['state'][] = ['valid', 'upcoming', 'out_of_schedule'];
const STATE_TAG: Record<CommunityAuthorization['state'], string> = {
  valid: 'verde',
  upcoming: 'dorada',
  out_of_schedule: 'dorada',
  expired: '',
  used: '',
  revoked: 'roja',
};

export function CommunityInvitationsView({
  communityId,
  items,
  canManage,
  searched,
}: {
  communityId: string;
  items: CommunityAuthorization[];
  canManage: boolean;
  searched: boolean;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  if (items.length === 0) {
    return (
      <div className="vacio">
        <strong>{searched ? 'No hay invitaciones con esa búsqueda' : 'No hay invitaciones vigentes'}</strong>
        Cuando un vecino invite a alguien desde el portal, aparece acá.
      </div>
    );
  }
  return (
    <>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <p className="apagado">
        {items.length} {items.length === 1 ? 'invitación' : 'invitaciones'}
        {items.length >= 300 && ' (las 300 más nuevas: buscá para ver otras)'}.
      </p>
      <div className="tabla-caja">
        <table aria-label="Invitaciones del barrio">
          <thead>
            <tr>
              <th>UF</th>
              <th className="ancha">Invitado</th>
              <th>Cuándo vale</th>
              <th>Estado</th>
              {canManage && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <Row key={item.id} item={item} communityId={communityId} canManage={canManage} onDone={setNotice} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Row({
  item,
  communityId,
  canManage,
  onDone,
}: {
  item: CommunityAuthorization;
  communityId: string;
  canManage: boolean;
  onDone: (message: string) => void;
}) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [open, setOpen] = useState<'revoke' | 'curfew' | null>(null);
  const base = `/communities/${communityId}/authorizations/${item.id}`;
  const live = LIVE.includes(item.state);

  function revoke(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '');
    void action.run(async () => {
      await api('POST', `${base}/administration-revoke`, { reason });
      onDone(`Anulaste la invitación de ${item.guestName}: su QR y su enlace ya no sirven.`);
      setOpen(null);
      router.refresh();
    });
  }

  function saveCurfew(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const curfewTime = String(new FormData(event.currentTarget).get('curfewTime') ?? '').trim() || null;
    void action.run(async () => {
      await api('PUT', `${base}/curfew`, { curfewTime });
      onDone(
        curfewTime
          ? `${item.guestName} tiene toque de queda propio desde las ${curfewTime}.`
          : `${item.guestName} ya no tiene toque de queda propio.`,
      );
      setOpen(null);
      router.refresh();
    });
  }

  return (
    <tr aria-label={`Invitación de ${item.guestName}, UF ${item.lotCode}`}>
      <td>{item.lotCode}</td>
      <td>
        <strong>{item.guestName}</strong>
        {item.guestDocument && <span className="apagado"> · DNI {formatDocument(item.guestDocument)}</span>}
        <div className="apagado">
          {AUTHORIZATION_CATEGORY_LABEL[item.category]} ·{' '}
          {item.channel === 'guard_phone'
            ? `La cargó la guardia porque ${item.createdByName} avisó por teléfono`
            : item.channel === 'guard_companion'
              ? `Acompañante de una invitación de ${item.createdByName}`
              : `Invitó ${item.createdByName}`}
        </div>
        {item.curfewTime && <div className="apagado">Toque de queda propio: desde las {item.curfewTime}</div>}
        {item.revokeReason && (
          <div className="apagado">
            La anuló {item.revokedByName}: {item.revokeReason}
          </div>
        )}
        {open === 'revoke' && (
          <form className="ficha-fila obra-sumar" aria-label={`Anular la invitación de ${item.guestName}`} onSubmit={revoke}>
            <div className="campo">
              <label htmlFor={`${id}-motivo`}>Por qué la anulás</label>
              <input id={`${id}-motivo`} name="reason" required maxLength={300} />
            </div>
            <div className="campo angosto al-pie acciones">
              <button type="submit" className="boton chico peligro" disabled={action.pending}>
                Anular la invitación
              </button>
              <button type="button" className="boton chico secundario" onClick={() => setOpen(null)}>
                No, dejarla
              </button>
            </div>
          </form>
        )}
        {open === 'curfew' && (
          <form
            className="ficha-fila obra-sumar"
            aria-label={`Toque de queda de ${item.guestName}`}
            onSubmit={saveCurfew}
          >
            <div className="campo angosto">
              <label htmlFor={`${id}-hora`}>Desde las (HH:MM)</label>
              <HourInput id={`${id}-hora`} name="curfewTime" defaultValue={item.curfewTime ?? ''} placeholder="23:30" />
            </div>
            <div className="campo angosto al-pie acciones">
              <button type="submit" className="boton chico" disabled={action.pending}>
                Guardar la hora
              </button>
              <button type="button" className="boton chico secundario" onClick={() => setOpen(null)}>
                Cancelar
              </button>
            </div>
            <small className="apagado">Vacía, rige el toque de queda de siempre. Entre las 12:00 y las 05:00.</small>
          </form>
        )}
        <ErrorNote message={action.error} />
      </td>
      <td>{describeValidity(item)}</td>
      <td>
        <span className={`etiqueta ${STATE_TAG[item.state]}`}>{AUTHORIZATION_STATE_LABEL[item.state]}</span>
        {item.insideSince ? (
          <div className="apagado">Adentro desde las {formatTime(item.insideSince)}</div>
        ) : (
          item.lastEntryAt && <div className="apagado">Entró el {formatDayTime(item.lastEntryAt)}</div>
        )}
        {!item.hostCurrent && live && <div className="apagado">Quien invitó ya no es residente: no sirve.</div>}
      </td>
      {canManage && (
        <td>
          {live && open === null && (
            <details className="menu-acciones">
              <summary>Acciones</summary>
              <div>
                <button type="button" className="boton chico secundario" onClick={() => setOpen('curfew')}>
                  Toque de queda propio
                </button>
                <button type="button" className="boton chico secundario" onClick={() => setOpen('revoke')}>
                  Anular
                </button>
              </div>
            </details>
          )}
        </td>
      )}
    </tr>
  );
}
