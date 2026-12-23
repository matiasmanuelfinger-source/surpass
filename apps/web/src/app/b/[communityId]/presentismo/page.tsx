import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can, dayOf, weekOf } from '@/lib/labels';
import type { AttendanceReport, DutyGuard, DutyLeave, DutyPost } from '@/lib/types';
import { apiGet, apiSearch, getCommunity } from '@/server/api';
import { AttendanceView } from './attendance-view';

export const metadata: Metadata = { title: 'Presentismo' };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Presentismo de la guardia: el cuadrante de turnos de un período y, al lado de cada turno,
 * cuándo llegó y cuándo se fue esa persona según los turnos que abrió y cerró en el puesto.
 */
export default async function AttendancePage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ desde?: string; hasta?: string }>;
}) {
  const { communityId } = await params;
  const asked = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.attendance(community.actions)) notFound();
  const week = weekOf(dayOf(new Date()));
  const from = typeof asked.desde === 'string' && DAY.test(asked.desde) ? asked.desde : week.from;
  const to = typeof asked.hasta === 'string' && DAY.test(asked.hasta) ? asked.hasta : week.to;
  const base = `/communities/${communityId}/duty-slots`;
  const range = `from=${from}&to=${to}`;
  const [report, guards, posts, leaves] = await Promise.all([
    apiSearch<AttendanceReport>(`${base}?${range}`),
    apiGet<DutyGuard[]>(`${base}/guards`),
    apiGet<DutyPost[]>(`${base}/posts`),
    apiSearch<DutyLeave[]>(`${base}/leaves?${range}`),
  ]);
  return (
    <AttendanceView
      communityId={communityId}
      from={from}
      to={to}
      report={report.data}
      error={report.error}
      guards={guards}
      posts={posts}
      leaves={leaves.data ?? []}
      sheetHref={`/api/backend${base}/sheet?${range}`}
    />
  );
}
