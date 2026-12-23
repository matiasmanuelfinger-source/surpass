import Link from 'next/link';
import { can } from '@/lib/labels';
import { groupLinks, type NavLink } from '@/lib/home';
import type { Community, Me } from '@/lib/types';
import { Mark } from './brand';
import { CardTables, Lateral, LogoutButton, NavLinks } from './frame-client';
import { PendingConsultations } from './pending-consultations';
import { PushNudge } from './push-notices';

/** Los colores del barrio pisan los de SurPass solo dentro del lateral. */
export function brandStyle(
  brand?: { color: string | null; accent: string | null } | null,
): React.CSSProperties | undefined {
  if (!brand?.color) return undefined;
  return { '--negro': brand.color, ...(brand.accent ? { '--dorado': brand.accent } : {}) } as React.CSSProperties;
}

type Entry = false | { path: string; label: string; group: string };

/**
 * Secciones del barrio según lo que el rol puede hacer. Con muchas, el menú las agrupa: el vecino
 * por sus visitas, su UF y el barrio; la administración por seguridad, vecinos y configuración.
 */
function communityLinks(community: Community): NavLink[] {
  const a = community.actions;
  const staff =
    can.viewAllMovements(a) || can.readRegistry(a) || can.manageUsers(a) || can.configure(a) || can.manageRequests(a);
  const shared = staff ? 'Vecinos' : 'Barrio';
  const entries: Entry[] = [
    can.home(a) && !can.guardPost(a) && { path: 'inicio', label: 'Inicio', group: '' },
    can.guardPost(a) && { path: 'guardia', label: 'Puesto de guardia', group: '' },
    can.walkPatrols(a) && { path: 'ronda', label: 'Mi ronda', group: '' },
    can.raiseEmergency(a) && { path: 'emergencia', label: 'Emergencia', group: '' },
    can.invite(a) && { path: 'invitaciones', label: 'Invitaciones', group: 'Visitas' },
    can.invite(a) && { path: 'eventos', label: 'Eventos', group: 'Visitas' },
    can.viewOwnLot(a) && { path: 'mi-lote', label: 'Movimientos de mi UF', group: 'Visitas' },
    can.ownParcels(a) && { path: 'mis-paquetes', label: 'Mis paquetes', group: 'Mi UF' },
    can.ownFees(a) && { path: 'expensas', label: 'Expensas', group: 'Mi UF' },
    can.book(a) && { path: 'reservas', label: 'Reservas', group: 'Mi UF' },
    can.createRequests(a) && !can.manageRequests(a) && { path: 'pedidos', label: 'Pedidos y reclamos', group: 'Mi UF' },
    can.ownInfractions(a) && { path: 'infracciones', label: 'Infracciones', group: 'Mi UF' },
    can.ownWorks(a) && { path: 'mis-obras', label: 'Obras de mi UF', group: 'Mi UF' },
    can.manageHousehold(a) && { path: 'mi-grupo', label: 'Mi grupo familiar', group: 'Mi UF' },
    can.ownFacePhoto(a) && { path: 'mi-foto', label: 'Mi foto para el facial', group: 'Mi UF' },
    can.viewMovements(a) && { path: 'movimientos', label: 'Movimientos', group: 'Seguridad' },
    can.logbook(a) && { path: 'novedades', label: 'Libro de novedades', group: 'Seguridad' },
    can.parcels(a) && { path: 'paquetes', label: 'Paquetes', group: 'Seguridad' },
    can.allEvents(a) && { path: 'eventos-del-barrio', label: 'Eventos del barrio', group: 'Seguridad' },
    can.allInvitations(a) && { path: 'invitaciones-del-barrio', label: 'Invitaciones del barrio', group: 'Seguridad' },
    can.patrols(a) && { path: 'rondas', label: 'Rondas', group: 'Seguridad' },
    can.attendance(a) && { path: 'presentismo', label: 'Presentismo', group: 'Seguridad' },
    can.manageBlocks(a) && { path: 'bloqueos', label: 'Bloqueos', group: 'Seguridad' },
    can.emergencyHistory(a) && { path: 'emergencias', label: 'Emergencias', group: 'Seguridad' },
    can.reports(a) && { path: 'reportes', label: 'Reportes', group: 'Seguridad' },
    can.readRegistry(a) && { path: 'padron', label: 'Padrón', group: 'Vecinos' },
    can.manageRequests(a) && { path: 'pedidos', label: 'Pedidos y reclamos', group: 'Vecinos' },
    (can.infractions(a) || (can.reportInfractions(a) && !can.ownInfractions(a))) && {
      path: 'infracciones',
      label: 'Infracciones',
      group: staff ? 'Vecinos' : 'Seguridad',
    },
    can.announcements(a) && { path: 'comunicados', label: 'Comunicados', group: shared },
    can.polls(a) && { path: 'votaciones', label: 'Votaciones', group: shared },
    can.documents(a) && { path: 'documentos', label: 'Documentos', group: shared },
    can.manageFees(a) && { path: 'expensas', label: 'Expensas', group: 'Vecinos' },
    can.manageAmenities(a) && { path: 'espacios', label: 'Espacios comunes', group: 'Vecinos' },
    can.manageWorks(a) && { path: 'obras', label: 'Obras', group: 'Vecinos' },
    can.manageUsers(a) && { path: 'usuarios', label: 'Usuarios', group: 'Configuración' },
    can.configure(a) && { path: 'accesos', label: 'Accesos y puestos', group: 'Configuración' },
    can.viewDevices(a) && { path: 'equipos', label: 'Equipos', group: 'Configuración' },
    can.sectors(a) && { path: 'sectores', label: 'Sectores', group: 'Configuración' },
    can.configure(a) && { path: 'reglas', label: 'Reglas de acceso', group: 'Configuración' },
    can.configure(a) && { path: 'ajustes', label: 'Ajustes del barrio', group: 'Configuración' },
    can.audit(a) && { path: 'auditoria', label: 'Auditoría', group: 'Configuración' },
  ];
  return entries
    .filter((e): e is Exclude<Entry, false> => Boolean(e))
    .map((e) => ({ href: `/b/${community.id}/${e.path}`, label: e.label, group: e.group }));
}

function platformLinks(me: Me, manyCommunities: boolean): NavLink[] {
  if (me.assignments.some((a) => a.role === 'super_admin')) {
    return [
      { href: '/barrios', label: 'Barrios', group: '' },
      { href: '/facturacion', label: 'Facturación', group: '' },
      { href: '/auditoria', label: 'Auditoría', group: '' },
    ];
  }
  // Fuera de un barrio (en Mi cuenta, con varios barrios): la lista para volver a uno.
  return manyCommunities ? [{ href: '/barrios', label: 'Mis barrios', group: '' }] : [];
}

/** Marco de todas las pantallas con sesión: marca, barrio en uso, secciones y usuario. */
/** Qué avisos le llegan al teléfono a quien tiene estas acciones en el barrio, o null si ninguno. */
function pushReason(actions: string[]): string | null {
  const resident = can.respondConsultations(actions);
  const guard = can.respondEmergencies(actions) && can.guardPost(actions);
  if (resident && guard) return 'Te avisamos las consultas por tus visitas y, en tu turno, las emergencias.';
  if (resident) return 'Te avisamos cuando la guardia te consulta por una visita, aunque tengas el teléfono bloqueado.';
  if (guard) return 'Mientras tengas el turno abierto, te avisamos las emergencias de los vecinos aunque tengas el teléfono bloqueado.';
  return null;
}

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
  const links: NavLink[] = community ? communityLinks(community) : platformLinks(me, manyCommunities);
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
        <div className="lateral-cuenta">
          <strong>{me.fullName}</strong>
          <span>{me.email}</span>
          <div>
            <Link href="/mi-cuenta" className="enlace-cuenta">
              Mi cuenta
            </Link>
            <LogoutButton />
          </div>
        </div>
        {links.length > 0 && <NavLinks groups={groupLinks(links)} />}
      </Lateral>
      <main className="contenido">
        <CardTables />
        {community && can.respondConsultations(community.actions) && (
          <PendingConsultations communityId={community.id} />
        )}
        {community && pushReason(community.actions) && <PushNudge what={pushReason(community.actions)!} />}
        {children}
      </main>
    </div>
  );
}
