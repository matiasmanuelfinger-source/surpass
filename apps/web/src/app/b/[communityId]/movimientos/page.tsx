import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, dayOf } from '@/lib/labels';
import type { MovementList, Shift } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { MovementsView } from './movements-view';

export const metadata: Metadata = { title: 'Movimientos' };

export default async function MovementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const { communityId } = await params;
  const { date } = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.viewMovements(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const canCorrect = can.correctMovements(community.actions);

  // La guardia ve su turno: sin turno abierto todavía no hay nada que mostrar.
  if (!can.viewAllMovements(community.actions)) {
    const { shift } = await apiGet<{ shift: Shift | null }>(`${base}/shifts/current`);
    if (!shift) {
      return (
        <>
          <div className="encabezado">
            <h1>Movimientos del turno</h1>
          </div>
          <div className="vacio">
            <strong>No tenés un turno abierto</strong>
            Tomá un puesto para ver lo que pasa en el barrio durante tu turno.{' '}
            <Link href={`/b/${communityId}/guardia`}>Ir al puesto de guardia</Link>
          </div>
        </>
      );
    }
    const list = await apiGet<MovementList>(`${base}/movements`);
    return <MovementsView communityId={communityId} path={`${base}/movements`} initial={list} shift={shift} canCorrect={canCorrect} />;
  }

  const today = dayOf(new Date());
  const day = date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
  const path = `${base}/movements?date=${day}`;
  const list = await apiGet<MovementList>(path);
  return (
    <MovementsView
      key={day}
      communityId={communityId}
      path={path}
      initial={list}
      day={day}
      today={today}
      canCorrect={canCorrect}
    />
  );
}
