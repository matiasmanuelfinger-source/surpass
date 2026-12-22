import { Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent } from '../guard/guard-data';

/**
 * A quién le llega un aviso del barrio: personas con cuenta activa, rol de residente en el barrio
 * y un vínculo vigente con una UF activa (la misma regla que el portal: mientras rige un alquiler,
 * el propietario y su grupo no figuran). Con `lotIds`, solo los de esas UF.
 */
export async function residentUsers(tx: Tx, communityId: string, lotIds?: string[]): Promise<string[]> {
  const { rows } = await tx.query<{ user_id: string }>(
    `select distinct u.id as user_id
       from persons p
       join users u on u.id = p.user_id and u.password_hash is not null and u.is_active
      where exists (select 1 from lot_links k join lots l on l.id = k.lot_id and l.retired_at is null
                     where k.person_id = p.id and k.kind = any($1::text[]) and ${linkIsCurrent('k')}
                       and ($3::uuid[] is null or k.lot_id = any($3::uuid[])))
        and exists (select 1 from role_assignments ra
                     where ra.user_id = u.id and ra.community_id = $2 and ra.role = any($1::text[]))`,
    [RESIDENT_KINDS, communityId, lotIds ?? null],
  );
  return rows.map((r) => r.user_id);
}

/** El número de la UF, como lo dicen los avisos. */
export async function lotCode(tx: Tx, lotId: string): Promise<string> {
  const { rows } = await tx.query<{ code: string }>('select code from lots where id = $1', [lotId]);
  return rows[0]?.code ?? '';
}

/** Día y hora en Argentina, como los muestra el panel (dd/mm HH:MM). */
export async function shortWhen(tx: Tx, at: Date | string): Promise<string> {
  const { rows } = await tx.query<{ text: string }>(
    `select to_char($1::timestamptz at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI') as text`,
    [at],
  );
  return rows[0].text;
}

/** Un monto como se escribe en Argentina: «$ 85.000» o «$ 1.234,50». */
export function moneyText(amount: number | string): string {
  const value = Math.abs(Number(amount));
  const [whole, cents] = value.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `$ ${grouped}${cents === '00' ? '' : `,${cents}`}`;
}

/** Una fecha AAAA-MM-DD como dd/mm/aaaa. */
export function dayText(isoDay: string): string {
  const [y, m, d] = isoDay.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
