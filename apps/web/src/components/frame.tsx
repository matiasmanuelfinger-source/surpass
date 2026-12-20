import Link from 'next/link';
import { can } from '@/lib/labels';
import type { Community, Me } from '@/lib/types';
import { Mark } from './brand';
import { CardTables, Lateral, LogoutButton, NavLinks } from './frame-client';
import { PendingConsultations } from './pending-consultations';
import { FacePhotoReminder } from './face-photo-reminder';
import { UnreadAnnouncements } from './unread-announcements';

/** Los colores del barrio pisan los de SurPass solo dentro del lateral. */
export function brandStyle(
  brand?: { color: string | null; accent: string | null } | null,
): React.CSSProperties | undefined {
  if (!brand?.color) return undefined;
  return { '--negro': brand.color, ...(brand.accent ? { '--dorado': brand.accent } : {}) } as React.CSSProperties;
}

/** Marco de todas las pantallas con sesión: marca, barrio en uso, secciones y usuario. */
export function Frame({
  me,
  community,
  manyCommunities,
  children,
}: {
  me: Me;
  community?: Community;
  manyCommunities: boolean;
  children: React.ReactNode;
}) {
  const links = community
    ? [
        can.guardPost(community.actions) && { href: `/b/${community.id}/guardia`, label: 'Puesto de guardia' },
        can.walkPatrols(community.actions) && { href: `/b/${community.id}/ronda`, label: 'Mi ronda' },
        can.raiseEmergency(community.actions) && { href: `/b/${community.id}/emergencia`, label: 'Emergencia' },
        can.invite(community.actions) && { href: `/b/${community.id}/invitaciones`, label: 'Invitaciones' },
        can.invite(community.actions) && { href: `/b/${community.id}/eventos`, label: 'Eventos' },
        can.viewOwnLot(community.actions) && { href: `/b/${community.id}/mi-lote`, label: 'Movimientos de mi UF' },
        can.ownParcels(community.actions) && { href: `/b/${community.id}/mis-paquetes`, label: 'Mis paquetes' },
        can.ownWorks(community.actions) && { href: `/b/${community.id}/mis-obras`, label: 'Obras de mi UF' },
        can.book(community.actions) && { href: `/b/${community.id}/reservas`, label: 'Reservas' },
        can.createRequests(community.actions) &&
          !can.manageRequests(community.actions) && { href: `/b/${community.id}/pedidos`, label: 'Pedidos y reclamos' },
        can.manageHousehold(community.actions) && { href: `/b/${community.id}/mi-grupo`, label: 'Mi grupo familiar' },
        can.ownFacePhoto(community.actions) && { href: `/b/${community.id}/mi-foto`, label: 'Mi foto para el facial' },
        can.viewMovements(community.actions) && { href: `/b/${community.id}/movimientos`, label: 'Movimientos' },
        can.logbook(community.actions) && { href: `/b/${community.id}/novedades`, label: 'Libro de novedades' },
        can.parcels(community.actions) && { href: `/b/${community.id}/paquetes`, label: 'Paquetes' },
        can.allEvents(community.actions) && {
          href: `/b/${community.id}/eventos-del-barrio`,
          label: 'Eventos del barrio',
        },
        can.patrols(community.actions) && { href: `/b/${community.id}/rondas`, label: 'Rondas' },
        can.attendance(community.actions) && { href: `/b/${community.id}/presentismo`, label: 'Presentismo' },
        (can.infractions(community.actions) ||
          can.reportInfractions(community.actions) ||
          can.ownInfractions(community.actions)) && { href: `/b/${community.id}/infracciones`, label: 'Infracciones' },
        can.announcements(community.actions) && { href: `/b/${community.id}/comunicados`, label: 'Comunicados' },
        can.polls(community.actions) && { href: `/b/${community.id}/votaciones`, label: 'Votaciones' },
        can.fees(community.actions) && { href: `/b/${community.id}/expensas`, label: 'Expensas' },
        can.manageAmenities(community.actions) && { href: `/b/${community.id}/espacios`, label: 'Espacios comunes' },
        can.manageRequests(community.actions) && { href: `/b/${community.id}/pedidos`, label: 'Pedidos y reclamos' },
        can.reports(community.actions) && { href: `/b/${community.id}/reportes`, label: 'Reportes' },
        can.readRegistry(community.actions) && { href: `/b/${community.id}/padron`, label: 'Padrón' },
        can.manageWorks(community.actions) && { href: `/b/${community.id}/obras`, label: 'Obras' },
        can.manageBlocks(community.actions) && { href: `/b/${community.id}/bloqueos`, label: 'Bloqueos' },
        can.emergencyHistory(community.actions) && { href: `/b/${community.id}/emergencias`, label: 'Emergencias' },
        can.manageUsers(community.actions) && { href: `/b/${community.id}/usuarios`, label: 'Usuarios' },
        can.configure(community.actions) && { href: `/b/${community.id}/accesos`, label: 'Accesos y puestos' },
        can.viewDevices(community.actions) && { href: `/b/${community.id}/equipos`, label: 'Equipos' },
        can.sectors(community.actions) && { href: `/b/${community.id}/sectores`, label: 'Sectores' },
        can.configure(community.actions) && { href: `/b/${community.id}/reglas`, label: 'Reglas de acceso' },
        can.configure(community.actions) && { href: `/b/${community.id}/ajustes`, label: 'Ajustes del barrio' },
        can.audit(community.actions) && { href: `/b/${community.id}/auditoria`, label: 'Auditoría' },
      ].filter((link): link is { href: string; label: string } => Boolean(link))
    : me.assignments.some((a) => a.role === 'super_admin')
      ? [
          { href: '/barrios', label: 'Barrios' },
          { href: '/facturacion', label: 'Facturación' },
          { href: '/auditoria', label: 'Auditoría' },
        ]
      : manyCommunities
        ? // Fuera de un barrio (en Mi cuenta, con varios barrios): la lista para volver a uno.
          [{ href: '/barrios', label: 'Mis barrios' }]
        : [];
  return (
    <div className="marco">
      <Lateral
        style={community ? brandStyle(community.brand) : undefined}
        head={
          <>
            <Link href="/" className="marca">
              <Mark />
              SurPass
            </Link>
            {community && <span className="lateral-barrio-corto">{community.name}</span>}
          </>
        }
      >
        {community && (
          <div className="lateral-barrio">
            {community.brand?.logoVersion && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/backend/communities/${community.id}/brand/logo?v=${community.brand.logoVersion}`}
                alt={`Logo de ${community.name}`}
                className="lateral-logo"
              />
            )}
            <strong>{community.name}</strong>
            {manyCommunities && <Link href="/barrios">Cambiar de barrio</Link>}
          </div>
        )}
        {links.length > 0 && <NavLinks links={links} />}
        <div className="lateral-pie">
          <strong>{me.fullName}</strong>
          <span>{me.email}</span>
          <Link href="/mi-cuenta" className="enlace-cuenta">
            Mi cuenta
          </Link>
          <LogoutButton />
        </div>
      </Lateral>
      <main className="contenido">
        <CardTables />
        {community && can.respondConsultations(community.actions) && (
          <PendingConsultations communityId={community.id} />
        )}
        {community && can.readAnnouncements(community.actions) && <UnreadAnnouncements communityId={community.id} />}
        {community && can.ownFacePhoto(community.actions) && <FacePhotoReminder communityId={community.id} />}
        {children}
      </main>
    </div>
  );
}
