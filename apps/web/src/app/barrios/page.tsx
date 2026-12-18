import type { Metadata } from 'next';
import Link from 'next/link';
import { Frame } from '@/components/frame';
import { COMMUNITY_KIND_LABEL } from '@/lib/labels';
import { getCommunities, getMe } from '@/server/api';
import { NewCommunityForm } from './new-community-form';

export const metadata: Metadata = { title: 'Barrios' };

export default async function CommunitiesPage() {
  const [me, communities] = await Promise.all([getMe(), getCommunities()]);
  const managesPlatform = me.assignments.some((a) => a.role === 'super_admin');
  return (
    <Frame me={me} manyCommunities={communities.length > 1}>
      <div className="encabezado">
        <div>
          <h1>Barrios</h1>
          <p>{managesPlatform ? 'Todos los barrios de la plataforma.' : 'Los barrios en los que tenés un rol.'}</p>
        </div>
      </div>
      {communities.length === 0 ? (
        <div className="vacio">
          <strong>{managesPlatform ? 'Todavía no hay barrios' : 'Tu cuenta no tiene un rol en ningún barrio'}</strong>
          {managesPlatform
            ? 'Creá el primero con el formulario de abajo.'
            : 'Pedile a la administración de tu barrio que te dé de alta.'}
        </div>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Tipo</th>
              </tr>
            </thead>
            <tbody>
              {communities.map((c) => (
                <tr key={c.id} className="clic">
                  <td>
                    <Link className="fila-enlace" href={`/b/${c.id}`}>
                      {c.name}
                    </Link>
                  </td>
                  <td>{COMMUNITY_KIND_LABEL[c.kind]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {managesPlatform && (
        <section className="seccion">
          <h2>Agregar un barrio</h2>
          <NewCommunityForm />
        </section>
      )}
    </Frame>
  );
}
