'use client';

import type { GuardLot } from '@/lib/types';

/** Acompañante que la guardia carga en la entrada: con esto se le genera su propia invitación. */
export interface CompanionRow {
  key: number;
  fullName: string;
  documentNumber: string;
}

/**
 * Acompañantes que llegan sin invitación propia. La guardia carga nombre y documento de cada uno
 * y, al registrar el ingreso, cada uno queda con su invitación de un día y su propio ingreso. Si
 * son más de los que dice la invitación, hay que marcar quién de la UF los autorizó.
 */
export function CompanionsField({
  id,
  rows,
  onChange,
  declared,
  residents,
  authorizedBy,
  onAuthorizedBy,
  disabled,
}: {
  id: string;
  rows: CompanionRow[];
  onChange: (rows: CompanionRow[]) => void;
  /** Acompañantes que declaró quien invitó. */
  declared: number;
  /** Residentes de la UF que pueden autorizar, para cuando vienen más de los declarados. */
  residents: GuardLot['residents'] | null;
  authorizedBy: string;
  onAuthorizedBy: (personId: string) => void;
  disabled: boolean;
}) {
  const update = (key: number, change: Partial<CompanionRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const add = () => onChange([...rows, { key: Date.now() + rows.length, fullName: '', documentNumber: '' }]);
  const exceeds = rows.length > declared;

  return (
    <fieldset className="acompanantes" disabled={disabled}>
      <legend>Acompañantes sin invitación</legend>
      <p className="apagado">
        {declared === 0
          ? 'La invitación es sin acompañantes. Si viene alguien más, cargalo y marcá quién de la UF lo autorizó.'
          : `La invitación es para ${declared} ${declared === 1 ? 'acompañante' : 'acompañantes'}. Cargá a cada uno y le queda su invitación.`}
      </p>
      {rows.map((row, index) => (
        <fieldset className="acompanante" key={row.key}>
          <legend>Acompañante {index + 1}</legend>
          <div className="ficha-fila">
            <div className="campo">
              <label htmlFor={`${id}-acompanante-${row.key}-nombre`}>Nombre y apellido</label>
              <input
                id={`${id}-acompanante-${row.key}-nombre`}
                value={row.fullName}
                onChange={(e) => update(row.key, { fullName: e.target.value })}
                maxLength={120}
                required
              />
            </div>
            <div className="campo angosto">
              <label htmlFor={`${id}-acompanante-${row.key}-documento`}>Documento</label>
              <input
                id={`${id}-acompanante-${row.key}-documento`}
                value={row.documentNumber}
                onChange={(e) => update(row.key, { documentNumber: e.target.value })}
                inputMode="numeric"
                maxLength={20}
                required
              />
            </div>
            <button
              type="button"
              className="boton chico secundario"
              aria-label={`Quitar al acompañante ${index + 1}`}
              onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
            >
              Quitar
            </button>
          </div>
        </fieldset>
      ))}
      {exceeds && (
        <div className="campo">
          <label htmlFor={`${id}-acompanantes-autorizo`}>
            Quién de la UF autorizó a los que no estaban en la invitación
          </label>
          <select
            id={`${id}-acompanantes-autorizo`}
            value={authorizedBy}
            onChange={(e) => onAuthorizedBy(e.target.value)}
            required
          >
            <option value="">{residents === null ? 'Buscando residentes…' : 'Elegí al residente que atendió'}</option>
            {(residents ?? [])
              .filter((r) => r.canApprove)
              .map((r) => (
                <option key={r.personId} value={r.personId}>
                  {r.fullName}
                  {r.phone ? ` · ${r.phone}` : ''}
                </option>
              ))}
          </select>
        </div>
      )}
      <button type="button" className="boton chico secundario" onClick={add}>
        Sumar un acompañante
      </button>
    </fieldset>
  );
}
