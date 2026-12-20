import { HttpException, HttpStatus } from '@nestjs/common';
import { Database } from '../db/database';

/** Pedidos por minuto que admite un enlace de invitado, para mirar y para guardar. */
export const PUBLIC_LINK_LIMITS = { view: 30, save: 10 } as const;
export type PublicLinkUse = keyof typeof PUBLIC_LINK_LIMITS;

export const PUBLIC_LINK_TOO_MANY = 'Demasiados pedidos desde este enlace. Esperá un minuto y probá de nuevo.';

/**
 * Suma un pedido a la cuenta de ese enlace y frena con 429 si pasó el máximo. La cuenta arranca
 * con el primer pedido y dura un minuto; pasado ese minuto vuelve a empezar. La suma es un solo
 * `insert … on conflict`, así dos pedidos a la vez no se pisan. De paso, de vez en cuando, borra
 * las cuentas de más de una hora, que ya no frenan a nadie.
 */
export async function countPublicLinkUse(db: Database, credentialId: string, use: PublicLinkUse): Promise<void> {
  const { rows } = await db.query<{ hits: number }>(
    `insert into public_link_hits (credential_id, kind, window_start, hits)
     values ($1, $2, now(), 1)
     on conflict (credential_id, kind) do update
       set window_start = case when public_link_hits.window_start <= now() - interval '1 minute'
                               then now() else public_link_hits.window_start end,
           hits = case when public_link_hits.window_start <= now() - interval '1 minute'
                       then 1 else public_link_hits.hits + 1 end
     returning hits`,
    [credentialId, use],
  );
  if (Math.random() < 0.02)
    await db.query(`delete from public_link_hits where window_start < now() - interval '1 hour'`);
  if (rows[0].hits > PUBLIC_LINK_LIMITS[use])
    throw new HttpException(PUBLIC_LINK_TOO_MANY, HttpStatus.TOO_MANY_REQUESTS);
}
