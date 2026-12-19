import type { Metadata } from 'next';
import { Frame } from '@/components/frame';
import { ROLE_LABEL } from '@/lib/labels';
import { getCommunities, getMe } from '@/server/api';
import { CloseMySessions } from './close-my-sessions';

export const metadata: Metadata = { title: 'Mi cuenta' };

/** La cuenta de quien ingresó: sus datos y el cierre de todas sus sesiones. */
export default async function MyAccountPage() {
  const [me, communities] = await Promise.all([getMe(), getCommunities()]);
  const communityName = new Map(communities.map((c) => [c.id, c.name]));
  const roles = me.assignments.map((a) =>
    a.communityId ? `${ROLE_LABEL[a.role]} en ${communityName.get(a.communityId) ?? 'un barrio'}` : ROLE_LABEL[a.role],
  );

  return (
    <Frame me={me} manyCommunities={communities.length > 1}>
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
        <CloseMySessions />
      </div>
    </Frame>
  );
}
