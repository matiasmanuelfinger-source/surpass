import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CATEGORY_LABEL, can, formatTime } from '@/lib/labels';
import { residentCards, staffCards, type HomeCard } from '@/lib/home';
import type {
  AnnouncementSummary,
  Emergency,
  FeeAccount,
  FeeBalance,
  Infraction,
  InsideEntry,
  OwnFacePhoto,
  Parcel,
  Poll,
  Portal,
  ServiceRequest,
  Work,
} from '@/lib/types';
import { apiGet, getCommunity, getMe } from '@/server/api';

export const metadata: Metadata = { title: 'Inicio' };

/** Lo que no se pudo leer no arma su tarjeta: una sección caída no deja sin inicio. */
async function maybe<T>(allowed: boolean, path: string): Promise<T | undefined> {
  if (!allowed) return undefined;
  try {
    return await apiGet<T>(path);
  } catch {
    return undefined;
  }
}

const today = () =>
  new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(new Date());

function Cards({ cards }: { cards: HomeCard[] }) {
  return (
    <ul className="inicio-tarjetas">
      {cards.map((card) => (
        <li key={card.title}>
          <Link href={card.href} className="inicio-tarjeta" data-atencion={card.attention || undefined}>
            <span className="inicio-titulo">{card.title}</span>
            <strong className="inicio-valor">{card.value}</strong>
            <span className="inicio-detalle">{card.detail}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Inicio por perfil: el vecino ve lo suyo (paquetes, expensas, votaciones, comunicados) con el
 * botón para invitar a mano; la administración y su personal, lo pendiente del barrio.
 */
export default async function HomePage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const [community, me] = await Promise.all([getCommunity(communityId), getMe()]);
  const actions = community.actions;
  if (!can.home(actions)) notFound();
  const api = `/communities/${communityId}`;
  const base = `/b/${communityId}`;
  const resident = can.viewOwnLot(actions);
  const staff = can.viewAllMovements(actions) || can.manageFees(actions) || can.infractions(actions);

  const [portal, ownParcels, accounts, ownPolls, unread, ownRequests, facePhoto] = await Promise.all([
    maybe<Portal>(resident, `${api}/portal`),
    maybe<Parcel[]>(can.ownParcels(actions), `${api}/parcels/mine`),
    maybe<FeeAccount[]>(can.ownFees(actions), `${api}/fees/mine`),
    maybe<Poll[]>(can.votePolls(actions) && !can.managePolls(actions), `${api}/polls`),
    maybe<AnnouncementSummary>(can.readAnnouncements(actions), `${api}/announcements/summary`),
    maybe<ServiceRequest[]>(can.createRequests(actions) && !can.manageRequests(actions), `${api}/requests/mine`),
    maybe<OwnFacePhoto>(can.ownFacePhoto(actions), `${api}/faces/mine`),
  ]);
  const [inside, emergencies, requests, infractions, parcels, balances, works, polls] = await Promise.all([
    maybe<InsideEntry[]>(can.viewAllMovements(actions), `${api}/movements/inside`),
    maybe<Emergency[]>(can.emergencyHistory(actions), `${api}/emergencies`),
    maybe<ServiceRequest[]>(can.manageRequests(actions), `${api}/requests?status=pending`),
    maybe<Infraction[]>(can.infractions(actions), `${api}/infractions?status=pending`),
    maybe<Parcel[]>(staff && can.parcels(actions), `${api}/parcels`),
    maybe<FeeBalance[]>(can.manageFees(actions), `${api}/fees/lots`),
    maybe<Work[]>(can.manageWorks(actions), `${api}/works`),
    maybe<Poll[]>(can.managePolls(actions), `${api}/polls`),
  ]);

  const mine = residentCards(base, {
    parcels: ownParcels,
    accounts,
    polls: ownPolls,
    unread,
    requests: ownRequests,
    facePhoto,
  });
  const barrio = staffCards(base, { inside, emergencies, requests, infractions, parcels, balances, works, polls });
  const firstName = (portal?.person?.fullName ?? me.fullName).split(' ')[0];
  const lots = portal?.lots.map((lot) => `UF ${lot.code}`).join(', ');

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>{staff ? `Hoy en ${community.name}` : `Hola, ${firstName}`}</h1>
          <p>
            {today()}
            {!staff && lots ? ` · ${lots}` : ''}
          </p>
        </div>
        {(can.invite(actions) || can.raiseEmergency(actions)) && (
          <div className="acciones">
            {can.invite(actions) && (
              <Link href={`${base}/invitaciones`} className="boton dorado">
                Invitar a alguien
              </Link>
            )}
            {can.raiseEmergency(actions) && (
              <Link href={`${base}/emergencia`} className="boton peligro">
                Emergencia
              </Link>
            )}
          </div>
        )}
      </div>

      {barrio.length > 0 && (
        <section className="seccion" aria-label="Lo pendiente del barrio">
          <Cards cards={barrio} />
        </section>
      )}
      {mine.length > 0 && (
        <section className="seccion" aria-labelledby="inicio-mio">
          <h2 id="inicio-mio" className={staff ? undefined : 'solo-lectores'}>
            Lo tuyo
          </h2>
          <Cards cards={mine} />
        </section>
      )}

      {inside && (
        <section className="seccion" aria-labelledby="adentro-titulo" id="adentro">
          <h2 id="adentro-titulo">Adentro ahora ({inside.length})</h2>
          {inside.length === 0 ? (
            <div className="vacio">
              <strong>No hay visitas adentro</strong>
              Cuando la guardia registra un ingreso, la persona aparece acá hasta que sale.
            </div>
          ) : (
            <ul className="adentro">
              {inside.map((entry) => (
                <li key={entry.entryId} className={entry.overdue || entry.pastCurfew ? 'excedido' : undefined}>
                  <div>
                    <strong>{entry.fullName}</strong>
                    <span className="apagado">
                      {CATEGORY_LABEL[entry.category]} · UF {entry.lotCode} · desde las {formatTime(entry.since)}
                      {entry.plate && ` · ${entry.plate}`}
                    </span>
                  </div>
                  {entry.pastCurfew ? (
                    <span className="etiqueta roja">Pasó el toque de queda</span>
                  ) : entry.overdue ? (
                    <span className="etiqueta roja">Pasó su permanencia</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
