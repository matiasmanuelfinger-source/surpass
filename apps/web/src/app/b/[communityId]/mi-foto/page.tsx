import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { OwnFacePhoto } from '@/components/face-photo';
import { can } from '@/lib/labels';
import type { OwnFacePhoto as OwnFacePhotoState } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Mi foto para el facial' };

/**
 * Portal del vecino: su foto para los faciales del barrio. La carga él mismo la primera vez; la
 * foto se revisa antes de guardarla para que el facial lo reconozca bien.
 */
export default async function OwnFacePhotoPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.ownFacePhoto(community.actions)) notFound();
  const state = await apiGet<OwnFacePhotoState>(`/communities/${communityId}/faces/mine`);
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Mi foto para el facial</h1>
          <p>Con tu foto cargada, los faciales del barrio te reconocen y te abren sin pasar por la guardia.</p>
        </div>
      </div>
      {state.personId === null ? (
        <div className="vacio">
          <strong>Todavía no podés cargar tu foto</strong>
          {state.message}
        </div>
      ) : (
        <OwnFacePhoto communityId={communityId} initial={state} />
      )}
    </>
  );
}
