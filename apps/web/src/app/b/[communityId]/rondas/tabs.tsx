import Link from 'next/link';

/** Pestañas de Rondas para quien arma los puntos: lo del día, o los puntos y recorridos. */
export function PatrolTabs({ communityId, current }: { communityId: string; current: 'dia' | 'puntos' }) {
  return (
    <nav className="pestanas" aria-label="Partes de las rondas">
      <Link href={`/b/${communityId}/rondas`} aria-current={current === 'dia' ? 'page' : undefined}>
        Rondas del día
      </Link>
      <Link href={`/b/${communityId}/rondas/puntos`} aria-current={current === 'puntos' ? 'page' : undefined}>
        Puntos y recorridos
      </Link>
    </nav>
  );
}
