import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { PatrolRound, PatrolRoute, PatrolSchedule, PostOption, Shift } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ScheduleList } from '../rondas/schedule-list';
import { MyRoundView } from './my-round-view';
import { ShiftCard } from './shift-card';

export const metadata: Metadata = { title: 'Mi ronda' };

/** Para quien recorre el barrio: elegir un recorrido, marcar los puntos y terminar la ronda. */
export default async function MyRoundPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.walkPatrols(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  // Quien también atiende el puesto toma turno desde el puesto de guardia; el rondín, desde acá.
  const ownShift = !can.guardPost(community.actions);
  const [routes, current, posts, shift, schedule] = await Promise.all([
    apiGet<PatrolRoute[]>(`${base}/patrol-routes`),
    apiGet<{ round: PatrolRound | null }>(`${base}/patrols/current`),
    ownShift ? apiGet<PostOption[]>(`${base}/guard/posts`) : Promise.resolve([]),
    ownShift ? apiGet<{ shift: Shift | null }>(`${base}/shifts/current`) : Promise.resolve({ shift: null }),
    apiGet<PatrolSchedule>(`${base}/patrol-schedule`),
  ]);
  return (
    <MyRoundView
      communityId={communityId}
      routes={routes}
      initial={current.round}
      schedule={<ScheduleList slots={schedule.slots} title="Rondas programadas de hoy" />}
      shiftCard={ownShift ? <ShiftCard communityId={communityId} posts={posts} initial={shift.shift} /> : null}
    />
  );
}
