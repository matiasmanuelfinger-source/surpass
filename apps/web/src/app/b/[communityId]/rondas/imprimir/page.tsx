import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import QRCode from 'qrcode';
import { can, formatCheckpointCode } from '@/lib/labels';
import type { Checkpoint } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { PrintButton } from '@/components/print-button';

export const metadata: Metadata = { title: 'Puntos de control para imprimir' };

/** Una hoja por punto, con el QR y el código escrito, para pegar en cada lugar del recorrido. */
export default async function PrintCheckpointsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.managePatrols(community.actions)) notFound();
  const checkpoints = (await apiGet<Checkpoint[]>(`/communities/${communityId}/checkpoints`)).filter(
    (p) => !p.retiredAt,
  );
  const sheets = await Promise.all(
    checkpoints.map(async (p) => ({
      ...p,
      qr: `data:image/svg+xml;utf8,${encodeURIComponent(
        await QRCode.toString(p.code, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }),
      )}`,
    })),
  );
  return (
    <>
      <div className="no-imprimir">
        <Link className="miga" href={`/b/${communityId}/rondas/puntos`}>
          Volver a los puntos
        </Link>
      </div>
      <div className="encabezado no-imprimir">
        <div>
          <h1>Puntos de control para imprimir</h1>
          <p>
            Imprimí esta página y pegá cada hoja en su lugar. Si cambiás el código de un punto, volvé a imprimir la
            suya.
          </p>
        </div>
        <PrintButton />
      </div>
      <div className="hojas-puntos">
        {sheets.map((p) => (
          <figure key={p.id} className="hoja-punto" aria-label={p.name}>
            <span className="hoja-punto-barrio">{community.name}</span>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.qr} alt={`QR del punto ${p.name}`} width={220} height={220} />
            <figcaption>
              <strong>{p.name}</strong>
              {p.hint && <span>{p.hint}</span>}
              <span className="codigo-punto">{formatCheckpointCode(p.code)}</span>
            </figcaption>
          </figure>
        ))}
      </div>
    </>
  );
}
