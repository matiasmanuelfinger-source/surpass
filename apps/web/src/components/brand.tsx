import Link from 'next/link';

/** Isotipo de SurPass: el poste y el brazo de una barrera, levantado. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect x="3" y="12" width="6" height="14" rx="1" fill="#d6aa4a" />
      <path d="M6 15 L25 4" stroke="#d6aa4a" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

/** Lo que la pantalla de ingreso muestra de un barrio con su marca. */
export interface PortadaBrand {
  name: string;
  logoSrc: string | null;
  color: string | null;
  accent: string | null;
}

export function Portada({ children, brand }: { children: React.ReactNode; brand?: PortadaBrand }) {
  const style = brand?.color
    ? ({ '--negro': brand.color, ...(brand.accent ? { '--dorado': brand.accent } : {}) } as React.CSSProperties)
    : undefined;
  return (
    <div className="portada" style={style}>
      <div className="barrera" aria-hidden="true" />
      <main className="portada-cuerpo">
        {brand ? (
          <div>
            {brand.logoSrc && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={brand.logoSrc} alt={`Logo de ${brand.name}`} className="portada-logo" />
            )}
            <div className="portada-titulo barrio">{brand.name}</div>
            <p className="portada-bajada">Ingresá con tu correo y tu contraseña.</p>
          </div>
        ) : (
          <div>
            <div className="portada-titulo">SurPass</div>
            <p className="portada-bajada">Quién entra, quién sale y quién lo autorizó, en cada acceso del barrio.</p>
          </div>
        )}
        {children}
      </main>
      <footer className="portada-pie">
        SurPass, de Sistemas Informáticos del Sur · <Link href="/privacidad">Política de privacidad</Link>
      </footer>
    </div>
  );
}
