'use client';

import { useEffect, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { useSubmit } from '@/lib/client';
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

/** Mi cuenta: activar o apagar los avisos en este teléfono. */
export function PushSettings({ what }: { what: string }) {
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
