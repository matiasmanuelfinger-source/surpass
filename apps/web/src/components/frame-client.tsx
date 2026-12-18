'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { panel } from '@/lib/client';
import { forgetOfflineData } from '@/lib/offline-client';

export function NavLinks({ links }: { links: { href: string; label: string }[] }) {
  const pathname = usePathname();
  return (
    <nav className="navegacion" aria-label="Secciones">
      {links.map((link) => (
        <Link key={link.href} href={link.href} aria-current={pathname.startsWith(link.href) ? 'page' : undefined}>
          {link.label}
        </Link>
      ))}
    </nav>
  );
}

export function LogoutButton() {
  async function logout() {
    forgetOfflineData();
    await panel('DELETE', '/api/session').catch(() => undefined);
    window.location.assign('/ingresar');
  }
  return (
    <button type="button" className="enlace-boton" onClick={logout}>
      Salir
    </button>
  );
}
