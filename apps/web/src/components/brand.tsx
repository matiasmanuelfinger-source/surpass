/** Isotipo de SurPass: el poste y el brazo de una barrera, levantado. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect x="3" y="12" width="6" height="14" rx="1" fill="#d6aa4a" />
      <path d="M6 15 L25 4" stroke="#d6aa4a" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function Portada({ children }: { children: React.ReactNode }) {
  return (
    <div className="portada">
      <div className="barrera" aria-hidden="true" />
      <main className="portada-cuerpo">
        <div>
          <div className="portada-titulo">SurPass</div>
          <p className="portada-bajada">Quién entra, quién sale y quién lo autorizó, en cada acceso del barrio.</p>
        </div>
        {children}
      </main>
      <footer className="portada-pie">SurPass, de Sistemas Informáticos del Sur</footer>
    </div>
  );
}
