import { writeAudit } from '../audit/audit';
import { Tx } from '../db/database';
import { activeBlockFor } from '../guard/block-list';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import type { DeviceKind } from '../devices/device-reads';
import { holders } from '../devices/device-reads';
import { samePersonAs } from '../registry/person-merge';

/** Vínculos con la UF que puede tener el público de un sector. */
export const AUDIENCE_KINDS = ['owner', 'cohabitant', 'tenant', 'employee', 'provider'] as const;
export const RESIDENTS = ['owner', 'cohabitant', 'tenant'];

const KIND_PLURAL: Record<string, string> = {
  owner: 'propietarios',
  cohabitant: 'convivientes',
  tenant: 'inquilinos',
  employee: 'empleados',
  provider: 'proveedores',
};
const DAY_NAME = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** El bloqueo de sector `alias` rige hoy: nadie lo levantó y no pasó su fecha de fin. */
export const sectorBlockIsActive = (alias: string) =>
  `(not exists (select 1 from sector_block_lifts x where x.block_id = ${alias}.id)
    and (${alias}.valid_until is null or ${alias}.valid_until >= ${TODAY}))`;

export interface SectorRow {
  id: string;
  name: string;
  audience: string[];
  days: number[];
  opens_at: string | null;
  closes_at: string | null;
  retired_at: Date | null;
}

/** Quiénes entran, dicho para una persona: «residentes», «residentes y empleados». */
export function audienceText(audience: string[]): string {
  const rest = audience.filter((k) => !RESIDENTS.includes(k));
  const parts = RESIDENTS.every((k) => audience.includes(k))
    ? ['residentes', ...rest.map((k) => KIND_PLURAL[k])]
    : audience.map((k) => KIND_PLURAL[k]);
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
}

/** Si el sector abre ahora, con el reloj de la base y en hora de Argentina; si no, por qué. */
export async function closedReason(tx: Tx, sector: SectorRow): Promise<string | null> {
  const { rows } = await tx.query<{ dow: number; now: string }>(
    `select extract(dow from now() at time zone '${TIME_ZONE}')::int as dow,
            to_char(now() at time zone '${TIME_ZONE}', 'HH24:MI:SS') as now`,
  );
  const { dow, now } = rows[0];
  const opens = sector.opens_at;
  const closes = sector.closes_at;
  // Pasada la medianoche, lo que abrió ayer sigue abierto hasta el cierre.
  const overnight = opens !== null && closes !== null && closes < opens;
  const fromYesterday = overnight && now < closes!;
  const day = fromYesterday ? (dow + 6) % 7 : dow;
  if (!sector.days.includes(day)) return `${sector.name} no abre hoy (${DAY_NAME[dow]}).`;
  if (opens === null || closes === null) return null;
  const open = overnight ? now >= opens || now < closes : now >= opens && now < closes;
  return open ? null : `${sector.name} abre de ${opens.slice(0, 5)} a ${closes.slice(0, 5)}.`;
}

export interface SectorDecision {
  decision: 'opened' | 'refused';
  reason: string;
  who: { personId: string; fullName: string; documentNumber: string | null } | null;
  lotId: string | null;
  lotCode: string | null;
}

/**
 * Lo que decide el equipo de un sector. A la entrada: que figure en el padrón con un vínculo del
 * público del sector, que no tenga prohibido entrar al barrio ni a ese sector (por persona o por
 * UF) y que el sector esté abierto. A la salida abre a cualquiera del padrón, para no dejar a
 * nadie encerrado. No registra movimientos ni pide guardia: el sector queda dentro del barrio.
 */
export async function decideSectorRead(
  tx: Tx,
  device: { id: string; community_id: string; kind: DeviceKind; direction: 'entry' | 'exit'; sector_id: string },
  value: string,
): Promise<SectorDecision> {
  const { rows } = await tx.query<SectorRow>(
    `select id, name, audience, days, to_char(opens_at, 'HH24:MI:SS') as opens_at,
            to_char(closes_at, 'HH24:MI:SS') as closes_at, retired_at
       from sectors where id = $1`,
    [device.sector_id],
  );
  const sector = rows[0];
  const found = await holders(tx, device.kind, value);
  const refuse = (reason: string, h = found[0]): SectorDecision => ({
    decision: 'refused',
    reason,
    who: h ? { personId: h.personId, fullName: h.fullName, documentNumber: h.documentNumber } : null,
    lotId: h?.lotId ?? null,
    lotCode: h?.lotCode ?? null,
  });
  if (sector.retired_at) return refuse(`${sector.name} está dado de baja: el equipo no abre.`);
  if (found.length === 0) return refuse('No figura en el padrón con un vínculo vigente.');

  if (device.direction === 'exit') {
    const h = found[0];
    return {
      decision: 'opened',
      reason: `Salió de ${sector.name}`,
      who: { personId: h.personId, fullName: h.fullName, documentNumber: h.documentNumber },
      lotId: h.lotId,
      lotCode: h.lotCode,
    };
  }

  const holder = found.find((h) => sector.audience.includes(h.kind));
  if (!holder) return refuse(`${sector.name} no es para ${KIND_PLURAL[found[0].kind]}: es para ${audienceText(sector.audience)}.`);
  const who = { personId: holder.personId, fullName: holder.fullName, documentNumber: holder.documentNumber };

  const block = await activeBlockFor(tx, who, null);
  if (block) {
    await writeAudit(tx, {
      actorUserId: null,
      communityId: device.community_id,
      action: 'block.hit',
      entity: 'block',
      entityId: block.id,
      detail: { blockId: block.id, deviceId: device.id, value, lotId: holder.lotId },
    });
    return refuse(`Tiene prohibido el ingreso: ${block.reason}.`, holder);
  }
  const sectorBlocks = await tx.query<{ id: string; reason: string; lot_id: string | null }>(
    `select b.id, b.reason, b.lot_id from sector_blocks b
      where b.sector_id = $1 and ${sectorBlockIsActive('b')}
        and (${samePersonAs('b.person_id', '$2::uuid')} or b.lot_id = any($3::uuid[]))
      order by b.created_at desc limit 1`,
    [sector.id, holder.personId, found.map((h) => h.lotId)],
  );
  const sectorBlock = sectorBlocks.rows[0];
  if (sectorBlock) {
    await writeAudit(tx, {
      actorUserId: null,
      communityId: device.community_id,
      action: 'sector_block.hit',
      entity: 'sector_block',
      entityId: sectorBlock.id,
      detail: { sectorId: sector.id, deviceId: device.id, lotId: holder.lotId },
    });
    const whom = sectorBlock.lot_id ? 'Su UF no puede' : 'No puede';
    return refuse(`${whom} entrar a ${sector.name}: ${sectorBlock.reason}.`, holder);
  }
  const closed = await closedReason(tx, sector);
  if (closed) return refuse(closed, holder);
  return { decision: 'opened', reason: `Entró a ${sector.name}`, who, lotId: holder.lotId, lotCode: holder.lotCode };
}
