import type { AuditFact } from '@/lib/types';

/** Los datos de una entrada de auditoría, como los dice la API: «UF: 12», «Filas: 3». */
export function AuditFacts({ facts }: { facts: AuditFact[] }) {
  if (facts.length === 0) return null;
  return (
    <ul className="auditoria-datos">
      {facts.map((fact) => (
        <li key={fact.label}>
          <span>{fact.label}:</span> {fact.value}
        </li>
      ))}
    </ul>
  );
}
