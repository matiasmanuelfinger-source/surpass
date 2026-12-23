'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { panel } from '@/lib/client';
import { forgetOfflineData } from '@/lib/offline-client';
import { forgetPushOnLogout } from '@/lib/push';

export function NavLinks({ groups }: { groups: { title: string | null; links: { href: string; label: string }[] }[] }) {
  const pathname = usePathname();
  const item = (link: { href: string; label: string }) => (
    <Link key={link.href} href={link.href} aria-current={pathname.startsWith(link.href) ? 'page' : undefined}>
      {link.label}
    </Link>
  );
  return (
    <nav className="navegacion" aria-label="Secciones">
      {groups.map((group, index) =>
        group.title === null ? (
          group.links.map(item)
        ) : (
          <div key={group.title} role="group" aria-labelledby={`menu-grupo-${index}`} className="navegacion-grupo">
            <span id={`menu-grupo-${index}`} className="navegacion-titulo">
              {group.title}
            </span>
            {group.links.map(item)}
          </div>
        ),
      )}
    </nav>
  );
}

export function LogoutButton() {
  async function logout() {
    forgetOfflineData();
    await forgetPushOnLogout();
    await panel('DELETE', '/api/session').catch(() => undefined);
    window.location.assign('/ingresar');
  }
  return (
    <button type="button" className="enlace-boton" onClick={logout}>
      Salir
    </button>
  );
}

/**
 * El lateral del panel. En la computadora se ve entero; en el teléfono queda una barra con la marca y
 * el botón «Menú», que abre las secciones y la cuenta. Al elegir una sección se cierra solo.
 */
export function Lateral({
  style,
  head,
  children,
}: {
  style?: React.CSSProperties;
  head: React.ReactNode;
  children: React.ReactNode;
}) {
  // Abierto en la dirección donde se abrió: al pasar a otra sección queda cerrado.
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  return (
    <aside className="lateral" style={style} data-abierto={open ? 'si' : undefined}>
      <div className="lateral-cabeza">
        {head}
        <button
          type="button"
          className="boton-menu"
          aria-expanded={open}
          aria-controls="menu-lateral"
          onClick={() => setOpenOn(open ? null : pathname)}
        >
          {open ? 'Cerrar el menú' : 'Menú'}
        </button>
      </div>
      <div
        className="lateral-cuerpo"
        id="menu-lateral"
        // Elegir una sección cierra el menú, también la que ya está abierta.
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('a')) setOpenOn(null);
        }}
      >
        {children}
      </div>
    </aside>
  );
}

/**
 * En el teléfono las tablas se leen como tarjetas: cada dato con el nombre de su columna al lado.
 * Acá se copia el título de cada columna a sus celdas (`data-label`), también en las tablas que
 * aparecen después, y el CSS hace el resto. En la computadora no cambia nada.
 */
export function CardTables() {
  useEffect(() => {
    const root = document.querySelector('.contenido');
    if (!root) return;
    const label = () => {
      for (const table of root.querySelectorAll('table')) {
        const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
        if (heads.length === 0) continue;
        table.classList.add('tarjetas');
        for (const row of table.querySelectorAll('tbody tr')) {
          [...row.children].forEach((cell, i) => {
            const head = heads[i];
            if (head && cell.getAttribute('data-label') !== head) cell.setAttribute('data-label', head);
          });
        }
      }
    };
    label();
    const watcher = new MutationObserver(label);
    watcher.observe(root, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, []);
  return null;
}
