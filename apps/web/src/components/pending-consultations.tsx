'use client';

import { useState } from 'react';
import { api } from '@/lib/client';
import { CATEGORY_LABEL, formatCountdown } from '@/lib/labels';
import { useLive, useNow } from '@/lib/live';
import type { PendingConsultation } from '@/lib/types';

/** Cada cuánto el portal pregunta si la guardia consultó algo. */
const POLL_MS = 3000;

/**
 * Aviso para el residente: la guardia tiene en el acceso a alguien sin invitación y pregunta si
 * lo deja pasar. Aparece arriba de cualquier pantalla del portal mientras la consulta se puede
 * responder. La API decide quién puede responder y cuál respuesta vale; acá solo se muestra.
 */
export function PendingConsultations({ communityId }: { communityId: string }) {
  const base = `/communities/${communityId}/portal/consultation-requests`;
  const { data, at, refresh } = useLive<PendingConsultation[]>(base, [], POLL_MS, { immediate: true });
  const now = useNow();
  const [sending, setSending] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [result, setResult] = useState<{ tone: 'exito' | 'nota' | 'error'; text: string } | null>(null);

  async function answer(request: PendingConsultation, outcome: 'approved' | 'rejected') {
    setSending(request.id);
    setConfirming(null);
    try {
      await api('POST', `${base}/${request.id}/answer`, { outcome });
      setResult(
        outcome === 'approved'
          ? { tone: 'exito', text: `Listo: la guardia ya sabe que aprobaste el ingreso de ${request.fullName}.` }
          : { tone: 'nota', text: `Listo: la guardia ya sabe que ${request.fullName} no entra a tu lote.` },
      );
    } catch (err) {
      // Otro residente respondió antes, la guardia la retiró o venció: la API lo dice en el mensaje.
      setResult({ tone: 'error', text: err instanceof Error ? err.message : 'No se pudo enviar la respuesta. Probá de nuevo.' });
    } finally {
      setSending(null);
      await refresh();
    }
  }

  const elapsed = (now - at) / 1000;
  const pending = data.filter((request) => request.secondsLeft - elapsed > 0);
  if (pending.length === 0 && !result) return null;

  return (
    <section className="consultas-guardia" aria-label="Consultas de la guardia">
      {result && (
        <p className={`aviso ${result.tone} con-cierre`} role="status">
          <span>{result.text}</span>
          <button type="button" className="enlace-boton" onClick={() => setResult(null)}>
            Entendido
          </button>
        </p>
      )}
      {pending.map((request) => {
        const busy = sending === request.id;
        return (
          <article key={request.id} className="llamado" aria-labelledby={`llamado-${request.id}`}>
            {request.hasPhoto && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                className="llamado-foto"
                src={`/api/backend${base}/${request.id}/photo`}
                alt={`Foto de ${request.fullName} tomada en el acceso`}
              />
            )}
            <div className="llamado-cuerpo">
              <p className="llamado-origen">
                La guardia consulta desde {request.gateName}, {request.guardPostName}
              </p>
              <h2 id={`llamado-${request.id}`}>{request.fullName} quiere entrar a tu lote</h2>
              <p className="llamado-datos">
                {CATEGORY_LABEL[request.category]} para el lote {request.lotCode}
                {request.companions > 0 && ` · con ${request.companions} ${request.companions === 1 ? 'acompañante' : 'acompañantes'}`}
                {request.plate && (
                  <>
                    {' · '}
                    <span className="patente">{request.plate}</span>
                  </>
                )}
              </p>
              {request.notes && <p className="llamado-motivo">Motivo: {request.notes}</p>}
              <div className="acciones">
                {confirming === request.id ? (
                  <>
                    <button type="button" className="boton peligro grande" disabled={busy} onClick={() => answer(request, 'rejected')}>
                      Sí, que no entre
                    </button>
                    <button type="button" className="boton claro" disabled={busy} onClick={() => setConfirming(null)}>
                      Volver
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="boton dorado grande" disabled={busy} onClick={() => answer(request, 'approved')}>
                      Aprobar el ingreso
                    </button>
                    <button type="button" className="boton claro grande" disabled={busy} onClick={() => setConfirming(request.id)}>
                      Rechazar
                    </button>
                  </>
                )}
              </div>
              <p className="llamado-tiempo">
                Podés responder desde acá durante{' '}
                <strong>{formatCountdown(request.secondsLeft - elapsed)}</strong>
                . Si no respondés, la guardia te llama por teléfono.
              </p>
            </div>
          </article>
        );
      })}
    </section>
  );
}
