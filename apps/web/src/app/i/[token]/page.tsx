import type { Metadata } from 'next';
import QRCode from 'qrcode';
import { Mark } from '@/components/brand';
import { AUTHORIZATION_CATEGORY_LABEL, describeValidity } from '@/lib/labels';
import type { PublicInvitation } from '@/lib/types';
import { PublicBusyError, publicApiGet } from '@/server/api';
import { ArrivalForm, GuestForm } from './guest-form';

// El enlace es personal: que no lo indexe ningún buscador ni viaje como referencia a otro sitio.
export const metadata: Metadata = {
  title: 'Tu invitación',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/** Mensaje para una invitación que ya no sirve. */
const ENDED: Partial<Record<PublicInvitation['state'], { title: string; text: string }>> = {
  revoked: { title: 'Esta invitación fue anulada', text: 'Hablá con quien te invitó para que te mande una nueva.' },
  expired: { title: 'Esta invitación venció', text: 'Si todavía vas a ir, pedile una nueva a quien te invitó.' },
  used: { title: 'Esta invitación ya se usó', text: 'Valía para un solo ingreso. Para volver a entrar hace falta una nueva.' },
};

/** Página del invitado: sin cuenta ni instalación, pensada para el teléfono. */
export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let invitation: PublicInvitation | null | 'busy' = null;
  if (/^[A-Za-z0-9_-]{1,100}$/.test(token)) {
    try {
      invitation = await publicApiGet<PublicInvitation>(`/public/invitations/${token}`);
    } catch (error) {
      if (!(error instanceof PublicBusyError)) throw error;
      invitation = 'busy';
    }
  }

  return (
    <div className="pase-pagina">
      <header className="pase-marca">
        <Mark size={24} />
        SurPass
      </header>
      <main className="pase">
        {invitation === 'busy' ? <Busy /> : invitation ? <Pass token={token} invitation={invitation} /> : <Missing />}
      </main>
      <footer className="portada-pie">SurPass, de Sistemas Informáticos del Sur</footer>
    </div>
  );
}

function Missing() {
  return (
    <div className="pase-cuerpo">
      <h1>No encontramos esta invitación</h1>
      <p>Revisá que el enlace esté completo, tal como te lo mandaron, o pedile uno nuevo a quien te invitó.</p>
    </div>
  );
}

function Busy() {
  return (
    <div className="pase-cuerpo">
      <h1>Esperá un minuto</h1>
      <p>Este enlace se abrió muchas veces seguidas. Esperá un minuto y volvé a abrirlo.</p>
    </div>
  );
}

async function Pass({ token, invitation }: { token: string; invitation: PublicInvitation }) {
  const ended = ENDED[invitation.state];
  const qrImage = invitation.qr
    ? `data:image/svg+xml;utf8,${encodeURIComponent(
        await QRCode.toString(invitation.qr, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }),
      )}`
    : null;

  return (
    <>
      <div className="pase-cabeza">
        <span>{invitation.communityName}</span>
        <h1>{invitation.guestName}</h1>
        <p>
          {invitation.hostName} te invitó a la UF {invitation.lotCode}.
        </p>
      </div>

      <div className="pase-cuerpo">
        <dl className="pase-datos">
          <div>
            <dt>Cuándo</dt>
            <dd>{describeValidity(invitation)}</dd>
          </div>
          <div>
            <dt>Tipo</dt>
            <dd>{AUTHORIZATION_CATEGORY_LABEL[invitation.category]}</dd>
          </div>
          {invitation.documentHint && (
            <div>
              <dt>Documento</dt>
              <dd>Termina en {invitation.documentHint}</dd>
            </div>
          )}
          {invitation.companions > 0 && (
            <div>
              <dt>Acompañantes</dt>
              <dd>{invitation.companions}</dd>
            </div>
          )}
          {invitation.communityAddress && (
            <div>
              <dt>Dónde queda</dt>
              <dd>
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(invitation.communityAddress)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {invitation.communityAddress}
                </a>
              </dd>
            </div>
          )}
          {invitation.guardPhone && (
            <div>
              <dt>Guardia</dt>
              <dd>
                <a href={`tel:${invitation.guardPhone.replace(/[^+0-9]/g, '')}`}>{invitation.guardPhone}</a>
              </dd>
            </div>
          )}
        </dl>

        {ended ? (
          <div className="aviso error" role="status">
            <strong>{ended.title}.</strong> {ended.text}
          </div>
        ) : qrImage ? (
          <>
            <figure className="pase-qr" data-codigo={invitation.qr}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrImage} alt="Código QR de tu invitación" width={280} height={280} />
              <figcaption>Mostrá este código en la entrada, junto con tu documento.</figcaption>
            </figure>
            {invitation.state === 'upcoming' && (
              <p className="aviso nota" role="status">
                Todavía no está vigente. {describeValidity(invitation)}.
              </p>
            )}
            {invitation.state === 'out_of_schedule' && (
              <p className="aviso nota" role="status">
                Ahora está fuera de su horario. Vale: {describeValidity(invitation).toLowerCase()}.
              </p>
            )}
            <p className="apagado">Podés guardar una captura de pantalla: el código es el mismo hasta que venza.</p>
            <ArrivalForm token={token} invitation={invitation} />
          </>
        ) : (
          <GuestForm token={token} invitation={invitation} />
        )}
      </div>
    </>
  );
}
