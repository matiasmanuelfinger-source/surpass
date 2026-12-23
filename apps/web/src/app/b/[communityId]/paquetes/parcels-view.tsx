'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { PhotoPicker, PhotoStrip } from '@/components/attached-photos';
import { SignaturePad } from '@/components/signature-pad';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { PARCEL_STATE_LABEL, PARCEL_STATE_TAG, formatDayTime, piecesText } from '@/lib/labels';
import type { Parcel, Shift } from '@/lib/types';
import { parcelMessage, whatsappLink } from '@/lib/whatsapp';

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

/** Empresas que más traen paquetes, para no escribirlas cada vez. */
const CARRIERS = ['Mercado Libre', 'Correo Argentino', 'Andreani', 'OCA', 'DHL', 'Rappi', 'PedidosYa'];

/** Qué es y de quién: "UF 10 · Mercado Libre · 2 bultos · Caja mediana". */
function summary(parcel: Parcel): string {
  return [`UF ${parcel.lotCode}`, parcel.carrier, piecesText(parcel.pieces), parcel.description]
    .filter(Boolean)
    .join(' · ');
}

/** Cómo salió de la guardia, en una línea. */
function exitText(parcel: Parcel): string {
  if (!parcel.handedAt) return '';
  const when = formatDayTime(parcel.handedAt);
  if (parcel.state === 'picked_up') return `Lo retiró ${parcel.pickedUpBy}, ${when}`;
  return `${PARCEL_STATE_LABEL[parcel.state]}, ${when}: ${parcel.handNote}`;
}

export function ParcelsView({
  communityId,
  communityName,
  waiting,
  history,
  lots,
  receives,
  shift,
}: {
  communityId: string;
  communityName: string;
  waiting: Parcel[];
  history: Parcel[] | null;
  lots: { id: string; code: string }[];
  receives: boolean;
  shift: Shift | null;
}) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}/parcels`;
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [photos, setPhotos] = useState<string[]>([]);
  const onShift = receives && shift !== null;

  function receive(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void form.run(async () => {
      setNotice(null);
      const parcel = await api<Parcel>('POST', base, {
        lotId: text(data, 'lotId'),
        recipientName: text(data, 'recipientName'),
        carrier: text(data, 'carrier'),
        description: text(data, 'description'),
        pieces: Number(text(data, 'pieces') || '1'),
        photos,
      });
      setNotice(
        `Recibiste el paquete para ${parcel.recipientName}, UF ${parcel.lotCode}. Avisale por WhatsApp desde la lista.`,
      );
      setFormKey((k) => k + 1);
      setPhotos([]);
      router.refresh();
    });
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Paquetes</h1>
          <p>
            Lo que llega para las UF y espera en la guardia. Al recibir un paquete, avisale al vecino por WhatsApp; al
            entregarlo, anotá quién lo retira.
          </p>
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      {receives && !shift && (
        <p className="aviso nota">
          Para recibir o entregar paquetes, primero tomá un puesto en{' '}
          <Link href={`/b/${communityId}/guardia`}>Puesto de guardia</Link>.
        </p>
      )}

      {onShift && (
        <form key={formKey} className="ficha" aria-labelledby={`${id}-recibir`} onSubmit={receive}>
          <h2 id={`${id}-recibir`}>Recibir un paquete</h2>
          <div className="ficha-campos">
            <div className="ficha-fila">
              <div className="campo angosto">
                <label htmlFor={`${id}-uf`}>UF</label>
                <select id={`${id}-uf`} name="lotId" required defaultValue="">
                  <option value="" disabled>
                    Elegí
                  </option>
                  {lots.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code}
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo">
                <label htmlFor={`${id}-para`}>Para quién</label>
                <input
                  id={`${id}-para`}
                  name="recipientName"
                  maxLength={120}
                  required
                  placeholder="Como dice la etiqueta"
                />
              </div>
            </div>
            <div className="ficha-fila">
              <div className="campo">
                <label htmlFor={`${id}-empresa`}>Empresa (opcional)</label>
                <input id={`${id}-empresa`} name="carrier" maxLength={80} list={`${id}-empresas`} />
                <datalist id={`${id}-empresas`}>
                  {CARRIERS.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
              <div className="campo">
                <label htmlFor={`${id}-que`}>Qué es (opcional)</label>
                <input id={`${id}-que`} name="description" maxLength={200} placeholder="Caja mediana, sobre, bolsa" />
              </div>
              <div className="campo angosto">
                <label htmlFor={`${id}-bultos`}>Bultos</label>
                <input id={`${id}-bultos`} name="pieces" type="number" min={1} max={20} defaultValue={1} required />
              </div>
            </div>
            <PhotoPicker photos={photos} onChange={setPhotos} noun="del paquete" />
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button type="submit" className="boton grande" disabled={form.pending}>
                {form.pending ? 'Recibiendo…' : 'Recibir el paquete'}
              </button>
            </div>
          </div>
        </form>
      )}

      <section className="seccion" aria-labelledby={`${id}-guardia`}>
        <h2 id={`${id}-guardia`}>En la guardia ({waiting.length})</h2>
        {waiting.length === 0 ? (
          <div className="vacio">
            <strong>No hay paquetes esperando</strong>
            Cuando la guardia reciba uno, aparece acá hasta que lo retiren.
          </div>
        ) : (
          waiting.map((parcel) => (
            <ParcelCard
              key={parcel.id}
              parcel={parcel}
              communityId={communityId}
              base={base}
              communityName={communityName}
              onShift={onShift}
              receives={receives}
              onNotice={setNotice}
            />
          ))
        )}
      </section>

      <section className="seccion" aria-labelledby={`${id}-historial`}>
        <h2 id={`${id}-historial`}>Historial</h2>
        {history === null ? (
          <p>
            <Link href={`/b/${communityId}/paquetes?ver=historial`}>Ver los últimos 200 paquetes</Link>
          </p>
        ) : history.length === 0 ? (
          <p className="apagado">Todavía no se recibió ningún paquete.</p>
        ) : (
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Recibido</th>
                  <th>UF</th>
                  <th>Para</th>
                  <th>Empresa</th>
                  <th>Estado</th>
                  <th>Salida</th>
                </tr>
              </thead>
              <tbody>
                {history.map((parcel) => (
                  <tr key={parcel.id}>
                    <td>{formatDayTime(parcel.receivedAt)}</td>
                    <td>{parcel.lotCode}</td>
                    <td>{parcel.recipientName}</td>
                    <td>{parcel.carrier ?? ''}</td>
                    <td>
                      <span className={`etiqueta ${PARCEL_STATE_TAG[parcel.state]}`}>
                        {PARCEL_STATE_LABEL[parcel.state]}
                      </span>
                    </td>
                    <td>
                      {exitText(parcel)}
                      {parcel.signed && (
                        <>
                          {' '}
                          <a href={`/api/backend/communities/${communityId}/parcels/${parcel.id}/signature`} target="_blank" rel="noreferrer">
                            Ver la firma
                          </a>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function ParcelCard({
  parcel,
  communityId,
  base,
  communityName,
  onShift,
  receives,
  onNotice,
}: {
  parcel: Parcel;
  communityId: string;
  base: string;
  communityName: string;
  onShift: boolean;
  receives: boolean;
  onNotice: (text: string) => void;
}) {
  const id = useId();
  const router = useRouter();
  const action = useSubmit();
  const [mode, setMode] = useState<'none' | 'deliver' | 'other'>('none');
  const [signature, setSignature] = useState<string | null>(null);
  const contacts = parcel.contacts ?? [];

  function handOff(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body =
      mode === 'deliver'
        ? { outcome: 'picked_up', pickedUpBy: text(data, 'pickedUpBy'), ...(signature ? { signature } : {}) }
        : { outcome: text(data, 'outcome'), note: text(data, 'note') };
    void action.run(async () => {
      await api('POST', `${base}/${parcel.id}/hand-off`, body);
      onNotice(
        mode === 'deliver'
          ? `Entregaste el paquete para ${parcel.recipientName} a ${text(data, 'pickedUpBy')}.`
          : `El paquete para ${parcel.recipientName} salió de la guardia.`,
      );
      router.refresh();
    });
  }

  return (
    <article className="obra paquete" aria-label={`Paquete para ${parcel.recipientName}, UF ${parcel.lotCode}`}>
      <div className="obra-cabeza">
        <div>
          <h3>{parcel.recipientName}</h3>
          <p>{summary(parcel)}</p>
          <p className="apagado">
            Recibido el {formatDayTime(parcel.receivedAt)} en {parcel.guardPostName}
            {parcel.receivedByName && `, por ${parcel.receivedByName}`}
          </p>
        </div>
      </div>
      <PhotoStrip
        count={parcel.photos}
        base={`/api/backend/communities/${communityId}/parcels/${parcel.id}/photos`}
        noun="del paquete"
      />
      {parcel.pickupBy && <PickupNote pickup={parcel.pickupBy} />}

      {receives && (
        <div className="avisar-whatsapp">
          {contacts.length === 0 ? (
            <span className="apagado">La UF no tiene teléfonos cargados en el padrón.</span>
          ) : (
            contacts.map((contact) => (
              <a
                key={`${contact.fullName}-${contact.phone}`}
                className="boton chico secundario"
                href={whatsappLink(contact.phone, parcelMessage(contact.fullName, communityName, parcel))}
                target="_blank"
                rel="noreferrer"
              >
                Avisarle a {contact.fullName} por WhatsApp
              </a>
            ))
          )}
        </div>
      )}

      {onShift && mode === 'none' && (
        <div className="acciones">
          <button type="button" className="boton chico" onClick={() => setMode('deliver')}>
            Entregar
          </button>
          <button type="button" className="boton chico secundario" onClick={() => setMode('other')}>
            Devolver o anular
          </button>
        </div>
      )}

      {onShift && mode !== 'none' && (
        <form
          className="ficha-fila obra-sumar"
          aria-label={
            mode === 'deliver'
              ? `Entregar el paquete para ${parcel.recipientName}`
              : `Devolver o anular el paquete para ${parcel.recipientName}`
          }
          onSubmit={handOff}
        >
          {mode === 'deliver' ? (
            <>
              <div className="campo">
                <label htmlFor={`${id}-quien`}>Quién lo retira</label>
                <input
                  id={`${id}-quien`}
                  name="pickedUpBy"
                  maxLength={120}
                  required
                  autoFocus
                  defaultValue={parcel.pickupBy?.name ?? ''}
                />
              </div>
              <SignaturePad label="Firma de quien lo retira (opcional)" onChange={setSignature} />
            </>
          ) : (
            <>
              <div className="campo angosto">
                <label htmlFor={`${id}-salida`}>Qué pasó</label>
                <select id={`${id}-salida`} name="outcome" defaultValue="returned">
                  <option value="returned">Se devolvió al remitente</option>
                  <option value="mistake">Se cargó por error</option>
                </select>
              </div>
              <div className="campo">
                <label htmlFor={`${id}-motivo`}>Motivo</label>
                <input id={`${id}-motivo`} name="note" maxLength={300} required />
              </div>
            </>
          )}
          <div className="campo angosto al-pie acciones">
            <button type="submit" className="boton chico" disabled={action.pending}>
              {mode === 'deliver' ? 'Entregar el paquete' : 'Registrar la salida'}
            </button>
            <button type="button" className="boton chico secundario" onClick={() => setMode('none')}>
              Cancelar
            </button>
          </div>
        </form>
      )}
      <ErrorNote message={action.error} />
    </article>
  );
}

/** A quién autorizó el vecino: la guardia lo ve antes de entregar, con el documento para pedirlo. */
export function PickupNote({ pickup }: { pickup: NonNullable<Parcel['pickupBy']> }) {
  return (
    <p className="aviso nota">
      {pickup.authorizedByName} autorizó a <strong>{pickup.name}</strong>
      {pickup.document ? ` (documento ${pickup.document})` : ''} a retirarlo.
    </p>
  );
}
