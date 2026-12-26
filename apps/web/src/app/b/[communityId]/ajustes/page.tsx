import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { CommunityProfile } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { ProfileForm } from './profile-form';

export const metadata: Metadata = { title: 'Ajustes del barrio' };

export default async function SettingsPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.configure(community.actions)) notFound();
  const profile = await apiGet<CommunityProfile>(`/communities/${communityId}/profile`);
  const base = `/b/${communityId}`;
  // Todo lo que se ajusta del barrio, en un solo lugar. Cada cosa tiene su pantalla.
  const places = [
    {
      href: `${base}/reglas`,
      title: 'Reglas de acceso',
      text: 'Tiempos de la consulta, márgenes de las invitaciones, permanencias, eventos y toque de queda.',
    },
    {
      href: `${base}/permisos`,
      title: 'Permisos del personal y la guardia',
      text: 'Qué puede hacer cada rol en este barrio: sacarle algo de fábrica o darle algo más de su grupo.',
    },
    { href: `${base}/marca`, title: 'Marca del barrio', text: 'Logo, colores del menú y pantalla de ingreso propia.' },
    {
      href: `${base}/accesos`,
      title: 'Accesos y puestos',
      text: 'Los accesos del barrio y los puestos de guardia de cada uno.',
    },
    can.manageFees(community.actions) && {
      href: `${base}/expensas?vista=cobro`,
      title: 'Cobro en línea',
      text: 'La cuenta de Mercado Pago del barrio, en la pestaña Cobro en línea de Expensas.',
    },
    can.viewDevices(community.actions) && {
      href: `${base}/equipos`,
      title: 'Equipos',
      text: 'Cámaras, faciales y lectores. Los da de alta soporte; la administración asigna los TAG.',
    },
    can.sectors(community.actions) && {
      href: `${base}/sectores`,
      title: 'Sectores',
      text: 'Gimnasio, sauna, SUM: quiénes entran, días, horario y bloqueos.',
    },
  ].filter((p): p is { href: string; title: string; text: string } => Boolean(p));

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Ajustes del barrio</h1>
          <p>Los datos de {profile.name} y todo lo que se puede ajustar, sin tocar la base de datos.</p>
        </div>
      </div>
      <ProfileForm communityId={communityId} profile={profile} />
      <section className="seccion" aria-labelledby="mas-ajustes">
        <h2 id="mas-ajustes">Más ajustes</h2>
        <ul className="ajustes-lista">
          {places.map((p) => (
            <li key={p.href}>
              <Link href={p.href}>{p.title}</Link>
              <span>{p.text}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
