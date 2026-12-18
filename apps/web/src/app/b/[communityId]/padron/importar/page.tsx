import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import { getCommunity } from '@/server/api';
import { ImportView } from './import-view';

export const metadata: Metadata = { title: 'Importar planilla' };

export default async function ImportPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.writeRegistry(community.actions)) notFound();
  return (
    <>
      <Link className="miga" href={`/b/${communityId}/padron`}>
        Volver al padrón
      </Link>
      <div className="encabezado">
        <div>
          <h1>Importar planilla</h1>
          <p>
            Cargá el padrón completo desde Excel o Google Sheets. Primero ves qué se va a cargar y recién después
            confirmás.
          </p>
        </div>
      </div>
      <ImportView communityId={communityId} />
    </>
  );
}
