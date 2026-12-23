import { ConflictException } from '@nestjs/common';
import { Tx } from '../db/database';
import { TODAY } from '../guard/guard-data';
import { requireInsuranceOf } from '../platform/access-rules';
import { PERSON_INSURANCE_UNTIL } from './insurance-documents.controller';

/** A quiénes del padrón se les pide seguro o ART cuando el barrio lo exige. */
export const INSURED_KINDS = ['employee', 'provider'];

/**
 * Si el barrio pide seguro al día (`requireInsurance`), el motivo por el que esta persona del padrón
 * no puede entrar con su vínculo `kind`; si puede, null. Solo cuenta lo que no se retiró.
 */
export async function insuranceRefusal(
  tx: Tx,
  communityId: string,
  personId: string,
  kind: string,
): Promise<string | null> {
  if (!INSURED_KINDS.includes(kind)) return null;
  const { rows } = await tx.query<{
    settings: unknown;
    until: string | null;
    ok: boolean;
  }>(
    `select c.settings, i.until, i.until >= to_char(${TODAY}, 'YYYY-MM-DD') as ok
       from communities c, (select ${PERSON_INSURANCE_UNTIL('$2::uuid')} as until) i
      where c.id = $1`,
    [communityId, personId],
  );
  const row = rows[0];
  if (!row || !requireInsuranceOf(row.settings) || row.ok) return null;
  const why = row.until
    ? `Su seguro o ART venció el ${row.until.split('-').reverse().join('/')}.`
    : 'No tiene seguro ni ART cargado.';
  return `${why} El barrio pide seguro o ART al día para que entren empleados y proveedores.`;
}

/** Frena el ingreso de quien no tiene el seguro al día, si el barrio lo pide. */
export async function refuseIfUninsured(
  tx: Tx,
  communityId: string,
  personId: string,
  kind: string,
): Promise<void> {
  const reason = await insuranceRefusal(tx, communityId, personId, kind);
  if (reason)
    throw new ConflictException({
      code: 'insurance_required',
      message: reason,
    });
}
