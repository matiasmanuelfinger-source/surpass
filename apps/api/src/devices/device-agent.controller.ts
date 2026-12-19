import { Body, Controller, Get, Header, Headers, Post, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/current-user';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { keyHash, parseDeviceKey, sameHash } from './device-keys';
import { DeviceRow, processRead } from './device-reads';
import { DeviceSecrets } from './device-secrets';

const readSchema = z.object({ value: z.string().trim().min(1).max(64) });

const INVALID_KEY = 'Clave de equipo inválida';

/**
 * Lo que habla el agente del barrio: la computadora del acceso que recibe lo que mandan las
 * cámaras, terminales y lectores (cada marca a su manera) y lo sube en un formato común. Entra
 * con la clave de cada equipo, sin sesión de usuario. Busca las órdenes de apertura preguntando.
 */
@Controller('device-agent')
export class DeviceAgentController {
  constructor(
    private readonly db: Database,
    private readonly secrets: DeviceSecrets,
  ) {}

  private async withDevice<T>(rawKey: unknown, fn: (tx: Tx, device: DeviceRow) => Promise<T>): Promise<T> {
    const parsed = parseDeviceKey(rawKey);
    if (!parsed) throw new UnauthorizedException(INVALID_KEY);
    return this.db.withCommunity(parsed.communityId, async (tx) => {
      const { rows } = await tx.query<DeviceRow & { key_hash: string }>(
        'select * from devices where id = $1 and retired_at is null',
        [parsed.deviceId],
      );
      const device = rows[0];
      if (!device || !sameHash(device.key_hash, keyHash(parsed.key))) throw new UnauthorizedException(INVALID_KEY);
      return fn(tx, device);
    });
  }

  @Public()
  @Post('reads')
  async read(@Headers('x-device-key') key: string | undefined, @Body() body: unknown) {
    const parsed = parseDeviceKey(key);
    if (!parsed) throw new UnauthorizedException(INVALID_KEY);
    const { value } = parseBody(readSchema, body);
    return this.withDevice(key, (tx, device) => processRead(tx, device, value, { simulated: false }));
  }

  /**
   * Cómo llegar al aparato y entrar: la IP, el puerto, el usuario y la clave que cargó soporte.
   * El agente la pide al arrancar; la clave va descifrada porque la necesita para hablar con el
   * equipo, y nunca queda guardada en ningún intermediario.
   */
  @Public()
  @Get('config')
  @Header('Cache-Control', 'no-store')
  async config(@Headers('x-device-key') key: string | undefined) {
    return this.withDevice(key, async (tx, device) => {
      const { rows } = await tx.query<{
        brand: string;
        host: string | null;
        port: number | null;
        username: string | null;
        password_sealed: Buffer | null;
        model: string | null;
        serial_number: string | null;
      }>('select brand, host, port, username, password_sealed, model, serial_number from devices where id = $1', [
        device.id,
      ]);
      const d = rows[0];
      return {
        id: device.id,
        name: device.name,
        brand: d.brand,
        kind: device.kind,
        direction: device.direction,
        host: d.host,
        port: d.port,
        username: d.username,
        password: d.password_sealed ? this.secrets.open(device.community_id, device.id, d.password_sealed) : null,
        model: d.model,
        serialNumber: d.serial_number,
      };
    });
  }

  /** Órdenes de apertura pendientes de este equipo. Cada una se entrega una sola vez. */
  @Public()
  @Get('commands')
  async commands(@Headers('x-device-key') key: string | undefined) {
    return this.withDevice(key, async (tx, device) => {
      const { rows } = await tx.query(
        `update device_commands set delivered_at = now()
          where id in (select id from device_commands where device_id = $1 and delivered_at is null
                        order by created_at for update skip locked)
          returning id, action, reason, created_at as "createdAt"`,
        [device.id],
      );
      return rows;
    });
  }
}
