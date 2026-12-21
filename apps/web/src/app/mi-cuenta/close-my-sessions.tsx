'use client';

import { ConfirmButton, ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';
import { forgetOfflineData } from '@/lib/offline-client';
import { forgetPushOnLogout } from '@/lib/push';

/**
 * Cierra la sesión en todos los dispositivos, también en este: un teléfono perdido, una
 * computadora prestada. La contraseña no cambia.
 */
export function CloseMySessions() {
  const action = useSubmit();

  function closeAll() {
    void action.run(async () => {
      await panel('DELETE', '/api/session/all');
      forgetOfflineData();
      await forgetPushOnLogout();
      window.location.assign('/ingresar?cerrado=sesiones');
    });
  }

  return (
    <section className="ficha pila" aria-labelledby="mis-sesiones">
      <h2 id="mis-sesiones">Sesiones abiertas</h2>
      <p style={{ margin: 0 }}>
        Si dejaste SurPass abierto en otro lado o perdiste el teléfono, cerrá la sesión en todos los dispositivos.
        También se cierra esta. Tu contraseña no cambia: para seguir, ingresá de nuevo.
      </p>
      <ErrorNote message={action.error} />
      <div className="acciones">
        <ConfirmButton
          label="Cerrar la sesión en todos los dispositivos"
          confirmLabel="Sí, cerrar todas mis sesiones"
          onConfirm={closeAll}
          disabled={action.pending}
        />
      </div>
    </section>
  );
}
