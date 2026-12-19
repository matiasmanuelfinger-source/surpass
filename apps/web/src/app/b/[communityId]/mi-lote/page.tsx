import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, approvedByText, can, dayOf, formatDate, formatTime } from '@/lib/labels';
import type { LotMovement, Portal } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';

export const metadata: Metadata = { title: 'Movimientos de mi UF' };

/** Por qué se permitió el ingreso, dicho para el residente. */
function reason(movement: LotMovement): string {
  if (movement.direction === 'exit') return '';
  if (movement.basis === 'authorization') return `Invitación de ${movement.authorizedBy}`;
  if (movement.basis === 'consultation') return approvedByText(movement.authorizedBy, movement.approvalChannel);
  if (movement.basis === 'registry') return 'Figura en el padrón de la UF';
  return 'Autorizó un supervisor de la guardia';
}

/** Portal del propietario: quién entró y salió de su UF. */
export default async function OwnLotPage({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ lote?: string }>;
}) {
  const { communityId } = await params;
  const { lote } = await searchParams;
  const community = await getCommunity(communityId);
  if (!can.viewOwnLot(community.actions)) notFound();
  const portal = await apiGet<Portal>(`/communities/${communityId}/portal`);
  const lot = portal.lots.find((l) => l.lotId === lote) ?? portal.lots[0];
  if (!lot) {
    return (
      <>
        <div className="encabezado">
          <h1>Movimientos de mi UF</h1>
        </div>
        <div className="vacio">
          <strong>Tu cuenta no está unida a una UF vigente</strong>
          Hablá con la administración del barrio para que te vincule a tu UF en el padrón.
        </div>
      </>
    );
  }
  const movements = await apiGet<LotMovement[]>(`/communities/${communityId}/lots/${lot.lotId}/movements`);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Movimientos de mi UF</h1>
          <p>Ingresos y egresos de la UF {lot.code} en los últimos 60 días, lo más nuevo primero.</p>
        </div>
      </div>

      {portal.lots.length > 1 && (
        <nav className="pestanas" aria-label="Tus UF">
          {portal.lots.map((option) => (
            <Link key={option.lotId} href={`?lote=${option.lotId}`} aria-current={option.lotId === lot.lotId ? 'page' : undefined}>
              UF {option.code}
            </Link>
          ))}
        </nav>
      )}

      {movements.length === 0 ? (
        <div className="vacio">
          <strong>Todavía no hay movimientos de la UF {lot.code}</strong>
          Cuando la guardia registre un ingreso o un egreso de tu UF, aparece acá.
        </div>
      ) : (
        <ul className="invitaciones" aria-label={`Movimientos de la UF ${lot.code}`}>
          {movements.map((movement) => (
            <li key={movement.id}>
              <div className="invitacion">
                <strong>
                  {movement.fullName}
                  {movement.companions > 0 && <span className="apagado"> + {movement.companions}</span>}
                </strong>
                <span>
                  <span className={`sentido ${movement.direction === 'entry' ? 'entro' : 'salio'}`}>
                    {movement.direction === 'entry' ? 'Entró' : 'Salió'}
                  </span>{' '}
                  <time dateTime={movement.occurredAt}>
                    {formatDate(dayOf(movement.occurredAt))} a las {formatTime(movement.occurredAt)}
                  </time>
                </span>
                <span className="apagado">
                  {[CATEGORY_LABEL[movement.category], movement.gateName, reason(movement)].filter(Boolean).join(' · ')}
                </span>
              </div>
              {movement.plate && <span className="patente">{movement.plate}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
