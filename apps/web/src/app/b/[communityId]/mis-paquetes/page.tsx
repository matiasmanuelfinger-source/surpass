import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PARCEL_STATE_LABEL, PARCEL_STATE_TAG, can, formatDayTime, piecesText } from '@/lib/labels';
import type { Parcel } from '@/lib/types';
import { PhotoStrip } from '@/components/attached-photos';
import { apiGet, getCommunity } from '@/server/api';
import { PickupNote } from '../paquetes/parcels-view';
import { PickupForm } from './pickup-form';

export const metadata: Metadata = { title: 'Mis paquetes' };

/** Portal del vecino: lo que lo espera en la guardia y lo que retiró en los últimos días (los que elige el barrio). */
export default async function OwnParcelsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.ownParcels(community.actions)) notFound();
  const parcels = await apiGet<Parcel[]>(`/communities/${communityId}/parcels/mine`);
  const waiting = parcels.filter((p) => p.state === 'waiting');
  const done = parcels.filter((p) => p.state !== 'waiting');
  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Mis paquetes</h1>
          <p>
            Lo que llegó para tu UF y espera en la guardia. Pasá a retirarlo cuando puedas, o autorizá a alguien a
            retirarlo por vos.
          </p>
        </div>
      </div>

      <section className="seccion" aria-labelledby="paquetes-esperando">
        <h2 id="paquetes-esperando">Te esperan en la guardia ({waiting.length})</h2>
        {waiting.length === 0 ? (
          <div className="vacio">
            <strong>No tenés paquetes en la guardia</strong>
            Cuando llegue uno para tu UF, la guardia lo anota y aparece acá.
          </div>
        ) : (
          waiting.map((parcel) => (
            <article key={parcel.id} className="obra paquete" aria-label={`Paquete para ${parcel.recipientName}`}>
              <h3>{parcel.recipientName}</h3>
              <p>{[parcel.carrier, piecesText(parcel.pieces), parcel.description].filter(Boolean).join(' · ')}</p>
              <p className="apagado">
                Llegó el {formatDayTime(parcel.receivedAt)}. Está en {parcel.guardPostName}, UF {parcel.lotCode}.
              </p>
              <PhotoStrip
                count={parcel.photos}
                base={`/api/backend/communities/${communityId}/parcels/${parcel.id}/photos`}
                noun="del paquete"
              />
              {parcel.pickupBy && <PickupNote pickup={parcel.pickupBy} />}
              <PickupForm communityId={communityId} parcel={parcel} />
            </article>
          ))
        )}
      </section>

      {done.length > 0 && (
        <section className="seccion" aria-labelledby="paquetes-retirados">
          <h2 id="paquetes-retirados">Ya retirados</h2>
          <ul className="adentro">
            {done.map((parcel) => (
              <li key={parcel.id}>
                <div>
                  <strong>
                    {parcel.recipientName}
                    {parcel.carrier && ` · ${parcel.carrier}`}
                  </strong>
                  <span className="apagado">
                    Llegó el {formatDayTime(parcel.receivedAt)}
                    {parcel.handedAt && `, salió el ${formatDayTime(parcel.handedAt)}`}
                    {parcel.pickedUpBy && `: lo retiró ${parcel.pickedUpBy}`}
                    {parcel.state !== 'picked_up' && parcel.handNote && `: ${parcel.handNote}`}
                    {parcel.signed && (
                      <>
                        {' · '}
                        <a href={`/api/backend/communities/${communityId}/parcels/${parcel.id}/signature`} target="_blank" rel="noreferrer">
                          Ver la firma
                        </a>
                      </>
                    )}
                  </span>
                </div>
                <span className={`etiqueta ${PARCEL_STATE_TAG[parcel.state]}`}>{PARCEL_STATE_LABEL[parcel.state]}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
