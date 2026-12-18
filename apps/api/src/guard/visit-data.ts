import { NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { blankAsNull, documentNumber } from '../common/fields';
import { Tx } from '../db/database';

/** Cuánto dura el efecto de un rechazo sobre nuevos intentos de la misma visita al mismo lote. */
export const REJECTION_HOURS = 12;

export const visitorSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  documentNumber: blankAsNull(documentNumber),
});
export const companionsField = z.number().int().min(0).max(50);

/** Quien quiere entrar: alguien del padrón o una visita con los datos que tomó el guardia. */
export interface Identity {
  personId: string | null;
  fullName: string;
  documentNumber: string | null;
}

/** Evita que dos puestos registren a la vez sobre la misma persona o el mismo ingreso. */
export const lock = (tx: Tx, key: string) => tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);

/** Clave para tomar de a uno todo lo que se registra sobre la misma persona en un barrio. */
export const identityKey = (communityId: string, who: Identity) =>
  `${communityId}:${who.personId ?? who.documentNumber ?? who.fullName.toLowerCase()}`;

export async function identify(
  tx: Tx,
  input: { personId?: string; visitor?: { fullName: string; documentNumber: string | null } },
): Promise<Identity> {
  if (input.personId === undefined) {
    const visitor = input.visitor as { fullName: string; documentNumber: string | null };
    return { personId: null, fullName: visitor.fullName, documentNumber: visitor.documentNumber };
  }
  const { rows } = await tx.query<{ full_name: string; document_number: string | null }>(
    'select full_name, document_number from persons where id = $1',
    [input.personId],
  );
  if (!rows[0]) throw new NotFoundException('La persona no existe en este barrio');
  return { personId: input.personId, fullName: rows[0].full_name, documentNumber: rows[0].document_number };
}

/**
 * La fila `alias` (una consulta o un pedido de consulta) es por la misma visita que los
 * parámetros $doc, $person y $name: mismo documento, misma ficha del padrón o mismo nombre.
 */
export const sameVisitor = (alias: string, doc: string, person: string, name: string) => `(
     (${doc}::text is not null and ${alias}.visitor_document = ${doc})
  or (${person}::uuid is not null and ${alias}.person_id = ${person})
  or search_text(${alias}.visitor_name) = search_text(${name}))`;

/** Rechazo vigente de esta visita a este lote, si lo hay. */
export async function activeRejection(tx: Tx, lotId: string, who: Identity): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `select q.id from consultations q
      where q.lot_id = $1 and q.outcome = 'rejected'
        and q.created_at > now() - make_interval(hours => $2)
        and ${sameVisitor('q', '$3', '$4', '$5')}
      order by q.created_at desc limit 1`,
    [lotId, REJECTION_HOURS, who.documentNumber, who.personId, who.fullName],
  );
  return rows[0]?.id ?? null;
}
