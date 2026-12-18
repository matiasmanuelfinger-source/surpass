import { Tx } from '../db/database';

export const WRITABLE_KINDS = ['general', 'incident', 'maintenance'] as const;
export const KINDS = [...WRITABLE_KINDS, 'handover'] as const;
export type LogbookKind = (typeof KINDS)[number];

/** Cuántas fotos lleva una novedad como máximo. La base repite el límite. */
export const MAX_PHOTOS = 3;
/** Desde el puesto se lee lo reciente: lo que necesita el turno, no el archivo del barrio. */
export const GUARD_WINDOW_HOURS = 48;
/** Sin pedir fechas, quien ve todo el barrio recibe la última semana. */
export const DEFAULT_DAYS = 7;
export const MAX_LISTED = 300;

interface EntryRow {
  id: string;
  kind: LogbookKind;
  body: string;
  createdAt: Date;
  authorName: string;
  guardPostId: string;
  guardPostName: string;
  gateName: string;
  shiftId: string;
  photos: number;
  readBy: string | null;
  readAt: Date | null;
}

/** Una nota de traspaso trae, además, quién recibió el puesto y dejó constancia de haberla leído. */
const ENTRY_SELECT = `
  select e.id, e.kind, e.body, e.created_at as "createdAt", e.author_name as "authorName",
         e.guard_post_id as "guardPostId", gp.name as "guardPostName", g.name as "gateName", e.shift_id as "shiftId",
         (select count(*)::int from logbook_photos ph where ph.entry_id = e.id) as photos,
         r.read_by as "readBy", r.read_at as "readAt"
    from logbook_entries e
    join guard_posts gp on gp.id = e.guard_post_id
    join gates g on g.id = gp.gate_id
    left join lateral (
      select u.full_name as read_by, n.handover_read_at as read_at
        from shifts n join users u on u.id = n.user_id
       where e.kind = 'handover' and n.handover_from_shift_id = e.shift_id
       order by n.handover_read_at limit 1) r on true`;

const toView = ({ readBy, readAt, ...entry }: EntryRow) => ({
  ...entry,
  handover: entry.kind === 'handover' ? { readBy, readAt } : null,
});
export type LogbookEntry = ReturnType<typeof toView>;

/** Novedades que cumplen `where`, con el orden y el tope que se pidan. */
export async function findEntries(tx: Tx, where: string, params: unknown[], tail: string): Promise<LogbookEntry[]> {
  const { rows } = await tx.query<EntryRow>(`${ENTRY_SELECT} where ${where} ${tail}`, params);
  return rows.map(toView);
}

/** Agrega una novedad al libro. El turno puede estar recién cerrado: la nota de traspaso se escribe al cerrar. */
export async function insertEntry(
  tx: Tx,
  entry: {
    communityId: string;
    shiftId: string;
    guardPostId: string;
    authorUserId: string;
    authorName: string;
    kind: LogbookKind;
    body: string;
  },
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into logbook_entries (community_id, shift_id, guard_post_id, author_user_id, author_name, kind, body)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [entry.communityId, entry.shiftId, entry.guardPostId, entry.authorUserId, entry.authorName, entry.kind, entry.body],
  );
  return rows[0].id;
}
