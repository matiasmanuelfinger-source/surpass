import { BadRequestException } from '@nestjs/common';
import { Tx } from '../db/database';

/** Cuánto tiempo el relé mantiene cerrado el contacto: lo que dura apretar el pulsador. */
export const RELAY_PULSE_SECONDS = 1;

export const NOT_A_READER = 'Este equipo es un relé de barrera: no lee, solo abre.';

export function channelRange(channels: number): string {
  return `Ese relé tiene ${channels} ${channels === 1 ? 'canal' : 'canales'}: elegí uno de 1 a ${channels}.`;
}

/** El canal pedido tiene que existir en el relé. */
export function requireChannel(channelNames: string[], channel: number): void {
  if (!Number.isInteger(channel) || channel < 1 || channel > channelNames.length) {
    throw new BadRequestException(channelRange(channelNames.length));
  }
}

interface QueueOpen {
  communityId: string;
  /** El equipo que pide abrir: una cámara, un facial, un lector o el propio relé. */
  deviceId: string;
  reason: string;
  readId?: string | null;
  requestedBy?: string | null;
  /** Solo cuando se abre el relé directo: qué barrera. */
  channel?: number | null;
}

/**
 * Deja la orden de abrir para el agente. Si el equipo abre su barrera con un relé, la orden va
 * al relé, con el canal, y recuerda de qué equipo salió; si no, va al propio equipo.
 */
export async function queueOpen(tx: Tx, input: QueueOpen): Promise<string> {
  const { rows: wired } = await tx.query<{ relay_device_id: string | null; relay_channel: number | null }>(
    'select relay_device_id, relay_channel from devices where id = $1',
    [input.deviceId],
  );
  const relayId = wired[0]?.relay_device_id ?? null;
  const target = relayId ?? input.deviceId;
  const channel = relayId ? wired[0].relay_channel : (input.channel ?? null);
  const { rows } = await tx.query<{ id: string }>(
    `insert into device_commands (community_id, device_id, reason, read_id, requested_by, channel, from_device_id)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [
      input.communityId,
      target,
      input.reason,
      input.readId ?? null,
      input.requestedBy ?? null,
      channel,
      relayId ? input.deviceId : null,
    ],
  );
  return rows[0].id;
}
