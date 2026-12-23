import type { Metadata } from 'next';
import { Frame } from '@/components/frame';
import Link from 'next/link';
import { ROLE_LABEL, formatDate } from '@/lib/labels';
import { getCommunities, getMe } from '@/server/api';
import { CloseMySessions } from './close-my-sessions';
import { PushSettings } from '@/components/push-notices';

export const metadata: Metadata = { title: 'Mi cuenta' };

/** Quienes reciben avisos en el teléfono: vecinos y guardia. */
const RESIDENT_ROLES = new Set(['owner', 'cohabitant', 'tenant']);
/** Los temas de avisos de los vecinos (los nombres viven en `PUSH_TOPIC_LABEL`). */
const RESIDENT_TOPICS = ['parcels', 'requests', 'announcements', 'fees', 'bookings', 'polls', 'infractions'];
/** Quienes reciben los avisos de faltas al turno y rondas sin hacer. */
const BOSS_ROLES = new Set(['community_admin', 'security_chief']);
/** Quienes reciben los avisos de seguros y ART: manejan obras y el padrón. */
const OFFICE_ROLES = new Set(['community_admin', 'community_staff']);
const PUSH_ROLES = new Set([...RESIDENT_ROLES, ...BOSS_ROLES, ...OFFICE_ROLES, 'guard', 'shift_supervisor']);

/** La cuenta de quien ingresó: sus datos y el cierre de todas sus sesiones. */
export default async function MyAccountPage() {
  const [me, communities] = await Promise.all([getMe(), getCommunities()]);
  const communityName = new Map(communities.map((c) => [c.id, c.name]));
  const roles = me.assignments.map((a) =>
    a.communityId ? `${ROLE_LABEL[a.role]} en ${communityName.get(a.communityId) ?? 'un barrio'}` : ROLE_LABEL[a.role],
  );

  return (
    <Frame
      me={me}
      community={communities.length === 1 ? communities[0] : undefined}
      manyCommunities={communities.length > 1}
    >
      <div className="encabezado">
        <div>
          <h1>Mi cuenta</h1>
          <p>
            {me.fullName}, {me.email}.
          </p>
        </div>
      </div>
      <div className="pila">
        <section className="ficha pila" aria-labelledby="mis-roles">
          <h2 id="mis-roles">Lo que hacés en SurPass</h2>
          {roles.length === 0 ? (
            <p className="apagado">Todavía no tenés roles.</p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
              {roles.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
        </section>
        <section className="ficha pila" aria-labelledby="mi-doble-factor">
          <h2 id="mi-doble-factor">Doble factor</h2>
          {me.secondFactor.enabled ? (
            <>
              <p style={{ margin: 0 }}>
                Activado el {formatDate(me.secondFactor.enabledAt!)}. Para entrar te pedimos la contraseña y el código
                de la app.
              </p>
              <p style={{ margin: 0 }} className={me.secondFactor.recoveryCodesLeft <= 3 ? 'aviso' : 'apagado'}>
                {me.secondFactor.recoveryCodesLeft === 1
                  ? 'Te queda 1 código de recuperación.'
                  : `Te quedan ${me.secondFactor.recoveryCodesLeft} códigos de recuperación.`}{' '}
                Si perdés el teléfono y no te quedan códigos, pedile a otro administrador que te quite el doble factor y
                activalo de nuevo.
              </p>
            </>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                No lo tenés activado. Con el doble factor, además de la contraseña vas a entrar con un código de la app
                de tu teléfono: una contraseña robada no alcanza para entrar.
              </p>
              <div className="acciones">
                <Link href="/doble-factor" className="boton secundario">
                  Activar el doble factor
                </Link>
              </div>
            </>
          )}
        </section>
        {me.assignments.some((a) => PUSH_ROLES.has(a.role)) && (
          <PushSettings
            what={
              me.assignments.some((a) => RESIDENT_ROLES.has(a.role))
                ? 'Te avisamos aunque tengas el teléfono bloqueado: las consultas de la guardia por tus visitas, tu aviso de emergencia, y lo del barrio que elijas abajo (paquetes, pedidos, comunicados, expensas, reservas, votaciones y actas).'
                : me.assignments.some((a) => BOSS_ROLES.has(a.role) || OFFICE_ROLES.has(a.role))
                  ? 'Te avisamos aunque tengas el teléfono bloqueado lo que elijas abajo, y si estás de turno, las emergencias de los vecinos.'
                  : 'Te avisamos aunque tengas el teléfono bloqueado: si estás de turno en la guardia, las emergencias de los vecinos.'
            }
            topics={[
              ...(me.assignments.some((a) => RESIDENT_ROLES.has(a.role)) ? RESIDENT_TOPICS : []),
              ...(me.assignments.some((a) => BOSS_ROLES.has(a.role)) ? ['guard'] : []),
              ...(me.assignments.some((a) => OFFICE_ROLES.has(a.role)) ? ['insurance'] : []),
            ]}
          />
        )}
        <CloseMySessions />
      </div>
    </Frame>
  );
}
