'use client';

import { useRouter } from 'next/navigation';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { PostOption } from '@/lib/types';

/** Primer paso del guardia: decir en qué puesto está. Sin puesto no se registra nada. */
export function TakePost({ communityId, posts }: { communityId: string; posts: PostOption[] }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  const take = (post: PostOption) =>
    run(async () => {
      await api('POST', `/communities/${communityId}/shifts`, { guardPostId: post.id });
      router.refresh();
    });

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Puesto de guardia</h1>
          <p>Elegí el puesto en el que estás para empezar tu turno. Todo lo que registres queda a tu nombre y en ese puesto.</p>
        </div>
      </div>
      <ErrorNote message={error} />
      {posts.length === 0 ? (
        <div className="vacio">
          <strong>Este barrio todavía no tiene puestos de guardia</strong>
          Pedile a la administración que cargue uno en Accesos y puestos.
        </div>
      ) : (
        <ul className="puestos">
          {posts.map((post) => (
            <li key={post.id}>
              <div>
                <strong>{post.name}</strong>
                <span className="apagado">{post.gateName}</span>
                <span className="apagado">
                  {post.onDuty.length === 0 ? 'Nadie de turno' : `De turno: ${post.onDuty.join(', ')}`}
                </span>
              </div>
              <button type="button" className="boton dorado" disabled={pending} onClick={() => take(post)}>
                Tomar {post.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
