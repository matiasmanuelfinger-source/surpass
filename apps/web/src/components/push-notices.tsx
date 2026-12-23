'use client';

import { useEffect, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { type PushSupport, disablePush, enablePush, pushEnabled, pushSupport } from '@/lib/push';

type State = { support: PushSupport; enabled: boolean; denied: boolean } | null;

function useNotices() {
  const [state, setState] = useState<State>(null);
  const refresh = async () => {
    const support = pushSupport();
    const enabled = support === 'ok' ? await pushEnabled().catch(() => false) : false;
    const denied = support === 'ok' && Notification.permission === 'denied';
    setState({ support, enabled, denied });
  };
  useEffect(() => {
    void refresh();
  }, []);
  return { state, refresh };
}

const NEEDS_INSTALL =
  'En iPhone los avisos llegan solo con SurPass en la pantalla de inicio: en Safari tocá Compartir y «Agregar a inicio», y abrilo desde ese ícono.';
const NEEDS_HTTPS = 'Los avisos necesitan una conexión segura (HTTPS). En la PC de pruebas no están disponibles.';
const DENIED =
  'Este teléfono tiene bloqueados los avisos de SurPass. Habilitalos en los ajustes de notificaciones del navegador y volvé a esta pantalla.';

/** Los avisos que cada uno puede apagar, en el orden en que se muestran. */
export const PUSH_TOPIC_LABEL: [string, string][] = [
  ['parcels', 'Paquetes que llegan a la guardia'],
  ['requests', 'Respuestas a tus pedidos y reclamos'],
  ['announcements', 'Comunicados'],
  ['fees', 'Expensas y pagos informados'],
  ['bookings', 'Reservas de espacios comunes'],
  ['polls', 'Encuestas y votaciones'],
  ['infractions', 'Actas de infracción de tu UF'],
  ['guard', 'Faltas al turno y rondas sin hacer'],
  ['insurance', 'Seguros y ART vencidos o por vencer'],
];

/** Qué avisos recibe: vale para todos sus teléfonos. */
function PushTopics({ shown }: { shown: string[] }) {
  const [muted, setMuted] = useState<string[] | null>(null);
  const action = useSubmit();
  useEffect(() => {
    void api<{ mutedTopics: string[] }>('GET', '/me/push')
      .then((r) => setMuted(r.mutedTopics))
      .catch(() => setMuted([]));
  }, []);
  if (muted === null) return null;
  const toggle = (topic: string, on: boolean) => {
    const before = muted;
    const next = on ? muted.filter((t) => t !== topic) : [...muted, topic];
    // Se marca enseguida; si no se pudo guardar, vuelve como estaba.
    setMuted(next);
    void action.run(async () => {
      try {
        const r = await api<{ mutedTopics: string[] }>('PUT', '/me/push/topics', { muted: next });
        setMuted(r.mutedTopics);
      } catch (err) {
        setMuted(before);
        throw err;
      }
    });
  };
  return (
    <fieldset className="pila" style={{ margin: 0 }}>
      <legend>Qué te avisamos</legend>
      <p className="ayuda" style={{ margin: 0 }}>
        Las consultas de la guardia y las emergencias llegan siempre.
      </p>
      {PUSH_TOPIC_LABEL.filter(([topic]) => shown.includes(topic)).map(([topic, label]) => (
        <label key={topic} className="casilla">
          <input
            type="checkbox"
            checked={!muted.includes(topic)}
            disabled={action.pending}
            onChange={(e) => toggle(topic, e.target.checked)}
          />{' '}
          {label}
        </label>
      ))}
      <ErrorNote message={action.error} />
    </fieldset>
  );
}

/** Mi cuenta: activar o apagar los avisos en este teléfono y, para los vecinos, elegir cuáles. */
export function PushSettings({ what, topics = [] }: { what: string; topics?: string[] }) {
  const { state, refresh } = useNotices();
  const action = useSubmit();
  const run = (fn: () => Promise<void>) =>
    void action.run(async () => {
      await fn();
      await refresh();
    });

  return (
    <section className="ficha pila" aria-labelledby="mis-avisos">
      <h2 id="mis-avisos">Avisos en este teléfono</h2>
      <p style={{ margin: 0 }}>{what}</p>
      {state === null ? null : state.support === 'needs-install' ? (
        <p className="aviso">{NEEDS_INSTALL}</p>
      ) : state.support === 'needs-https' ? (
        <p className="apagado">{NEEDS_HTTPS}</p>
      ) : state.support === 'unsupported' ? (
        <p className="apagado">Este navegador no tiene avisos. Probá con Chrome, Safari, Edge o Firefox.</p>
      ) : state.denied ? (
        <p className="aviso">{DENIED}</p>
      ) : state.enabled ? (
        <>
          <p style={{ margin: 0 }}>
            <span className="etiqueta verde">Activados</span> Te avisamos aunque el teléfono esté bloqueado.
          </p>
          {topics.length > 0 && <PushTopics shown={topics} />}
          <div className="acciones">
            <button type="button" className="boton secundario" disabled={action.pending} onClick={() => run(disablePush)}>
              Apagar los avisos en este teléfono
            </button>
          </div>
        </>
      ) : (
        <div className="acciones">
          <button type="button" className="boton" disabled={action.pending} onClick={() => run(enablePush)}>
            {action.pending ? 'Activando…' : 'Activar los avisos en este teléfono'}
          </button>
        </div>
      )}
      <ErrorNote message={action.error} />
    </section>
  );
}

const DISMISSED_KEY = 'surpass-avisos-mas-tarde';

/**
 * Arriba de las pantallas, para quien recibe avisos: invita a activarlos una vez. «Más tarde» lo
 * esconde en este teléfono; se pueden activar siempre desde Mi cuenta.
 */
export function PushNudge({ what }: { what: string }) {
  const { state, refresh } = useNotices();
  const [dismissed, setDismissed] = useState(true);
  const action = useSubmit();
  useEffect(() => setDismissed(localStorage.getItem(DISMISSED_KEY) === '1'), []);

  if (dismissed || state === null || state.enabled || state.denied) return null;
  if (state.support !== 'ok' && state.support !== 'needs-install') return null;
  const later = () => {
    localStorage.setItem(DISMISSED_KEY, '1');
    setDismissed(true);
  };
  return (
    <section className="aviso pila" aria-label="Avisos en este teléfono" style={{ marginBottom: '1rem' }}>
      <p style={{ margin: 0 }}>
        <strong>Activá los avisos en este teléfono.</strong> {what}
      </p>
      {state.support === 'needs-install' && <p style={{ margin: 0 }}>{NEEDS_INSTALL}</p>}
      <ErrorNote message={action.error} />
      <div className="acciones">
        {state.support === 'ok' && (
          <button
            type="button"
            className="boton"
            disabled={action.pending}
            onClick={() =>
              void action.run(async () => {
                await enablePush();
                await refresh();
              })
            }
          >
            Activar los avisos
          </button>
        )}
        <button type="button" className="boton secundario" onClick={later}>
          Más tarde
        </button>
      </div>
    </section>
  );
}
