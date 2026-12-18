'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useLive } from '@/lib/live';
import type { AnnouncementSummary } from '@/lib/types';

/** Los comunicados cambian poco: alcanza con mirar una vez por minuto. */
const POLL_MS = 60_000;

/**
 * Aviso para el vecino: la administración publicó algo que todavía no leyó. Aparece arriba de
 * cualquier pantalla del portal, menos en la de comunicados, donde ya los tiene a la vista.
 */
export function UnreadAnnouncements({ communityId }: { communityId: string }) {
  const href = `/b/${communityId}/comunicados`;
  const pathname = usePathname();
  const { data, refresh } = useLive<AnnouncementSummary>(
    `/communities/${communityId}/announcements/summary`,
    { unread: 0, latest: null },
    POLL_MS,
  );
  // Al cambiar de pantalla se vuelve a preguntar: si recién leyó los comunicados, el aviso se va.
  useEffect(() => {
    void refresh();
  }, [pathname, refresh]);
  if (data.unread === 0 || !data.latest || pathname.startsWith(href)) return null;

  return (
    <p className="aviso nota con-cierre" role="status">
      <span>
        {data.unread === 1 ? 'Tenés un comunicado sin leer' : `Tenés ${data.unread} comunicados sin leer`}
        {data.latest.readAt === null && `: «${data.latest.title}»`}.
      </span>
      <Link href={href} className="enlace">
        Leer comunicados
      </Link>
    </p>
  );
}
