import { Tx } from '../db/database';
import type { DeviceRow } from './device-reads';
import { blockIsActive } from '../guard/block-list';
import { sectorBlockIsActive } from '../sectors/sector-rules';
import { linkIsCurrent } from '../guard/guard-data';
import { samePersonAs } from '../registry/person-merge';

/** Tope de la foto para los faciales: las bibliotecas de caras de los terminales no aceptan más. */
export const MAX_FACE_PHOTO_BYTES = 200_000;
/** Lado más corto mínimo: con menos, el facial no encuentra los rasgos de la cara. */
export const MIN_FACE_PHOTO_SIDE = 320;

/**
 * Ancho y alto de un JPEG, leídos del bloque que los declara (SOF). Recorre los bloques del
 * encabezado sin decodificar la imagen. Nulo si no lo encuentra.
 */
export function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(at + 2);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (at + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

export type FaceState = 'loaded' | 'pending' | 'failed' | 'remove';

/**
 * Quiénes tienen que estar en el terminal facial `device` (una expresión SQL con su id): las
 * personas del padrón con foto, documento (el facial reconoce por DNI) y un vínculo vigente con
 * una UF activa, sin un bloqueo vigente. Si el facial está en un sector, además el vínculo tiene
 * que ser del público del sector, el sector tiene que estar en servicio y la persona y su UF no
 * pueden estar bloqueadas ahí. Una fila por persona, con su foto de hoy y sus UF.
 */
export const FACE_ROSTER = (device: string) => `
  select p.id as person_id, p.full_name, p.document_number, ph.id as photo_id,
         string_agg(distinct l.code, ', ' order by l.code) as lot_codes
    from persons p
    join person_photos ph on ph.person_id = p.id
    join lot_links k on k.person_id = p.id and ${linkIsCurrent('k')}
    join lots l on l.id = k.lot_id and l.retired_at is null
    join devices dv on dv.id = ${device}
    left join sectors sc on sc.id = dv.sector_id
   where p.document_number is not null
     and not exists (
       select 1 from block_list_entries b
        where ${blockIsActive('b')} and (${samePersonAs('b.person_id', 'p.id')} or b.document_number = p.document_number))
     and (dv.sector_id is null or (
           sc.retired_at is null
           and k.kind = any(sc.audience)
           and not exists (
             select 1 from sector_blocks sb
              where sb.sector_id = sc.id and ${sectorBlockIsActive('sb')}
                and (${samePersonAs('sb.person_id', 'p.id')} or sb.lot_id in (
                  select k2.lot_id from lot_links k2 where k2.person_id = p.id and ${linkIsCurrent('k2')})))))
   group by p.id, ph.id`;

/**
 * Estado de cada persona en el facial `device` (un parámetro de la consulta): lo que tiene que
 * estar contra el último aviso del agente para ese equipo. Cargada solo si el agente avisó que
 * cargó la foto de hoy; una foto nueva vuelve a quedar pendiente. Quien ya no va y figura cargado
 * queda por quitar hasta que el agente avisa que lo quitó.
 */
export const FACE_STATUS = (device: string) => `
  with expected as (${FACE_ROSTER(device)}),
  latest as (
    select distinct on (s.person_id) s.person_id, s.photo_id, s.result, s.message, s.simulated, s.reported_at
      from face_syncs s
     where s.device_id = ${device}
     order by s.person_id, s.reported_at desc, s.id
  )
  select coalesce(e.person_id, x.person_id) as "personId",
         coalesce(e.full_name, p.full_name) as "fullName",
         e.lot_codes as "lotCodes",
         case when e.person_id is null then 'remove'
              when x.photo_id = e.photo_id and x.result = 'loaded' then 'loaded'
              when x.photo_id = e.photo_id and x.result = 'failed' then 'failed'
              else 'pending' end as state,
         e.photo_id as "photoId",
         case when x.result = 'failed' then x.message end as message,
         coalesce(x.simulated, false) as simulated,
         x.reported_at as "reportedAt"
    from expected e
    full join latest x on x.person_id = e.person_id
    left join persons p on p.id = x.person_id
   where e.person_id is not null or x.result = 'loaded' or (x.result = 'failed' and x.photo_id is null)`;

export interface FaceStatusRow {
  personId: string;
  fullName: string;
  lotCodes: string | null;
  state: FaceState;
  photoId: string | null;
  message: string | null;
  simulated: boolean;
  reportedAt: Date | null;
}

export interface FaceSummary {
  expected: number;
  loaded: number;
  pending: number;
  failed: number;
  remove: number;
}

export function summarize(rows: FaceStatusRow[]): FaceSummary {
  const count = (state: FaceState) => rows.filter((r) => r.state === state).length;
  return {
    expected: rows.filter((r) => r.state !== 'remove').length,
    loaded: count('loaded'),
    pending: count('pending'),
    failed: count('failed'),
    remove: count('remove'),
  };
}

/**
 * En cuántos terminales faciales en servicio está cargada la foto de hoy de una persona, de
 * cuántos hay en el barrio.
 */
export async function faceTerminalsOf(tx: Tx, personId: string): Promise<{ loaded: number; total: number }> {
  const { rows } = await tx.query<{ loaded: number; total: number }>(
    `select count(*)::int as total,
            count(*) filter (where exists (
              select 1 from person_photos ph
               where ph.person_id = $1
                 and ph.id = (select s.photo_id from face_syncs s
                               where s.device_id = d.id and s.person_id = $1
                               order by s.reported_at desc, s.id limit 1)
                 and (select s.result from face_syncs s
                       where s.device_id = d.id and s.person_id = $1
                       order by s.reported_at desc, s.id limit 1) = 'loaded'))::int as loaded
       from devices d
      where d.kind = 'face_terminal' and d.retired_at is null
        and exists (select 1 from (${FACE_ROSTER('d.id')}) r where r.person_id = $1)`,
    [personId],
  );
  return rows[0];
}

export interface FaceSyncInput {
  personId: string;
  photoId: string | null;
  result: 'loaded' | 'removed' | 'failed';
  message: string | null;
}

/** Anota los avisos de un facial, en orden: el último de cada persona es su estado. */
export async function saveFaceSyncs(tx: Tx, device: DeviceRow, results: FaceSyncInput[], simulated: boolean) {
  for (const r of results) {
    await tx.query(
      `insert into face_syncs (community_id, device_id, person_id, photo_id, result, message, simulated)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [device.community_id, device.id, r.personId, r.photoId, r.result, r.message, simulated],
    );
  }
}
