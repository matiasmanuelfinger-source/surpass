'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import type { OwnFacePhoto } from '@/lib/types';

/**
 * Aviso para el vecino que todavía no cargó su foto para el facial. Aparece arriba de las
 * pantallas del portal hasta que la carga, menos en la de la foto, donde ya la está cargando.
 */
export function FacePhotoReminder({ communityId }: { communityId: string }) {
  const href = `/b/${communityId}/mi-foto`;
  const pathname = usePathname();
  const [canUpload, setCanUpload] = useState(false);

  useEffect(() => {
    let alive = true;
    api<OwnFacePhoto>('GET', `/communities/${communityId}/faces/mine`)
      .then((state) => alive && setCanUpload(state.canUpload))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [communityId, pathname]);

  if (!canUpload || pathname.startsWith(href)) return null;
  return (
    <p className="aviso nota con-cierre">
      <span>Cargá tu foto para entrar con el facial del barrio, sin esperar en la guardia.</span>
      <Link href={href} className="enlace">
        Cargar mi foto
      </Link>
    </p>
  );
}
