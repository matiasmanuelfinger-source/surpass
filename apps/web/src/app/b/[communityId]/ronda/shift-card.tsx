'use client';

import { useId, useState } from 'react';
import { ConfirmButton, ErrorNote } from '@/components/ui';
import { api, panel, useSubmit } from '@/lib/client';
import { forgetOfflineData } from '@/lib/offline-client';
import { formatTime } from '@/lib/labels';
import type { PostOption, Shift } from '@/lib/types';

/**
 * El turno del rondín. No registra en el puesto, pero toma uno al llegar y lo cierra al irse,
 * así figura en el presentismo y sus rondas quedan en ese turno.
 */
export function ShiftCard({
  communityId,
  posts,
  initial,
}: {
  communityId: string;
  posts: PostOption[];
  initial: Shift | null;
}) {
  const id = useId();
  const base = `/communities/${communityId}/shifts`;
  const [shift, setShift] = useState<Shift | null>(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useSubmit();

  function open(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const guardPostId = String(new FormData(event.currentTarget).get('guardPostId') ?? '');
    void action.run(async () => {
      setNotice(null);
      const opened = await api<Shift>('POST', base, { guardPostId });
      setShift(opened);
      setNotice(`Tomaste el turno en ${opened.guardPostName} a las ${formatTime(opened.startedAt)}.`);
    });
  }

  function close() {
    void action.run(async () => {
      setNotice(null);
      await api('POST', `${base}/current/close`, {});
      // Cerrar el turno cierra también la sesión: se borra la cookie y se vuelve a ingresar.
      forgetOfflineData();
      await panel('DELETE', '/api/session').catch(() => undefined);
      window.location.assign('/ingresar?cerrado=turno');
    });
  }

  return (
    <section className="ficha turno-rondin" aria-labelledby={`${id}-turno`}>
      <h2 id={`${id}-turno`}>Mi turno</h2>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <ErrorNote message={action.error} />
      {shift ? (
        <div className="acciones">
          <p>
            Estás de turno en <strong>{shift.guardPostName}</strong> desde las {formatTime(shift.startedAt)}.
          </p>
          <ConfirmButton
            label="Cerrar mi turno"
            confirmLabel="Sí, cerrar mi turno y salir"
            onConfirm={close}
            disabled={action.pending}
          />
        </div>
      ) : posts.length === 0 ? (
        <p className="apagado">No hay puestos en servicio para tomar turno. Avisale a tu jefe.</p>
      ) : (
        <form onSubmit={open} aria-label="Tomar turno">
          <p className="apagado">Al llegar, tomá turno en tu puesto: así figura tu horario en el presentismo.</p>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-puesto`}>Puesto</label>
                <select id={`${id}-puesto`} name="guardPostId" required>
                  {posts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.gateName})
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo angosto al-pie">
                <button type="submit" className="boton" disabled={action.pending}>
                  Tomar turno
                </button>
              </div>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
