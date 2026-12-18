import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { LogbookKind, LogbookList, Shift } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { LogbookView } from './logbook-view';

export const metadata: Metadata = { title: 'Libro de novedades' };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: LogbookKind[] = ['general', 'incident', 'maintenance', 'handover'];

/**
 * Libro de novedades de la guardia. La guardia de turno escribe y lee lo de las últimas 48 horas;
 * quien ve todo el barrio lee cualquier período. Qué ve cada uno lo decide la API.
 */
export default async function LogbookPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ desde?: string; hasta?: string; puesto?: string; tipo?: string }>;
}) {
  const { communityId } = await params;
  const asked = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.logbook(community.actions)) notFound();
  const base = `/communities/${communityId}`;
  const seesAll = can.viewAllMovements(community.actions);
  const shift = can.writeLogbook(community.actions)
    ? (await apiGet<{ shift: Shift | null }>(`${base}/shifts/current`)).shift
    : null;

  // La guardia lee el libro con su turno abierto.
  if (!seesAll && !shift) {
    return (
      <>
        <div className="encabezado">
          <h1>Libro de novedades</h1>
        </div>
        <div className="vacio">
          <strong>No tenés un turno abierto</strong>
          Tomá un puesto para leer y escribir el libro de novedades.{' '}
          <Link href={`/b/${communityId}/guardia`}>Ir al puesto de guardia</Link>
        </div>
      </>
    );
  }

  // Lo que no tiene la forma esperada se ignora, en vez de mostrar un error por un enlace mal copiado.
  const period =
    seesAll && asked.desde && asked.hasta && DAY.test(asked.desde) && DAY.test(asked.hasta) && asked.desde <= asked.hasta
      ? { from: asked.desde, to: asked.hasta }
      : null;
  const filters = {
    from: period?.from ?? '',
    to: period?.to ?? '',
    postId: seesAll && asked.puesto && UUID.test(asked.puesto) ? asked.puesto : '',
    kind: (seesAll && KINDS.includes(asked.tipo as LogbookKind) ? asked.tipo : '') as LogbookKind | '',
  };
  const query = new URLSearchParams();
  if (period) {
    query.set('from', period.from);
    query.set('to', period.to);
  }
  if (filters.postId) query.set('postId', filters.postId);
  if (filters.kind) query.set('kind', filters.kind);
  const path = `${base}/logbook/entries${query.size > 0 ? `?${query}` : ''}`;
  const list = await apiGet<LogbookList>(path);

  return (
    <LogbookView
      key={path}
      communityId={communityId}
      path={path}
      initial={list}
      shift={shift}
      seesAll={seesAll}
      filters={filters}
    />
  );
}
