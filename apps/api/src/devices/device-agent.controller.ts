import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Headers,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/current-user';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { keyHash, parseDeviceKey, sameHash } from './device-keys';
import { DeviceRow, processRead } from './device-reads';
import { RELAY_PULSE_SECONDS } from './barrier-relay';
import { DeviceSecrets } from './device-secrets';
import { FACE_ROSTER, saveFaceSyncs } from './face-roster';

const readSchema = z.object({ value: z.string().trim().min(1).max(64) });

const INVALID_KEY = 'Clave de equipo inválida';
/** Cada cuánto se anota que el agente está hablando con un equipo. */
const AGENT_SEEN_EVERY_SECONDS = 30;
const NOT_A_FACE_TERMINAL = 'Este equipo no es un terminal facial: no lleva fotos.';

const reportSchema = z
  .object({
    results: z
      .array(
        z
          .object({
            personId: z.string().uuid(),
            photoId: z.string().uuid().nullish().transform((v) => v ?? null),
            result: z.enum(['loaded', 'removed', 'failed']),
            message: z.string().trim().min(1).max(300).nullish().transform((v) => v ?? null),
          })
          .strict()
          .refine((r) => r.result !== 'loaded' || r.photoId !== null, {
            path: ['photoId'],
            message: 'Para avisar que cargó una persona, mandá qué foto cargó',
          }),
      )
      .min(1, 'Mandá al menos un resultado')
      .max(500, 'Mandá hasta 500 resultados por vez'),
  })
  .strict();

function requireFaceTerminal(device: DeviceRow): void {
  if (device.kind !== 'face_terminal') throw new ConflictException(NOT_A_FACE_TERMINAL);
}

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
      // El agente está hablando con este equipo: se anota a lo sumo una vez cada 30 segundos.
      await tx.query(
        `update devices set agent_seen_at = now()
          where id = $1 and (agent_seen_at is null or agent_seen_at < now() - interval '${AGENT_SEEN_EVERY_SECONDS} seconds')`,
        [device.id],
      );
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
        channel_names: string[] | null;
      }>(
        'select brand, host, port, username, password_sealed, model, serial_number, channel_names from devices where id = $1',
        [device.id],
      );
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
        // Un relé de barrera: qué barrera es cada canal y cuánto dura el pulso.
        ...(d.channel_names
          ? {
              channels: d.channel_names.map((name, i) => ({ channel: i + 1, name })),
              pulseSeconds: RELAY_PULSE_SECONDS,
            }
          : {}),
      };
    });
  }

  /**
   * Órdenes de apertura pendientes de este equipo. Cada una se entrega una sola vez. A un relé le
   * llegan con el canal (qué barrera) y de qué equipo salieron.
   */
  @Public()
  @Get('commands')
  async commands(@Headers('x-device-key') key: string | undefined) {
    return this.withDevice(key, async (tx, device) => {
      const { rows } = await tx.query(
        `update device_commands set delivered_at = now()
          where id in (select id from device_commands where device_id = $1 and delivered_at is null
                        order by created_at for update skip locked)
          returning id, action, channel, from_device_id as "fromDeviceId", reason, created_at as "createdAt"`,
        [device.id],
      );
      return rows;
    });
  }

  /**
   * Quiénes tienen que estar cargados en este terminal facial, con la foto de hoy de cada uno. El
   * agente compara con lo que tiene el equipo: carga lo nuevo o cambiado y quita lo que sobra.
   */
  @Public()
  @Get('faces')
  @Header('Cache-Control', 'no-store')
  async faces(@Headers('x-device-key') key: string | undefined) {
    return this.withDevice(key, async (tx, device) => {
      requireFaceTerminal(device);
      const { rows } = await tx.query(
        `select r.person_id as "personId", r.document_number as "documentNumber", r.full_name as "fullName",
                r.photo_id as "photoId"
           from (${FACE_ROSTER('$1')}) r order by r.full_name, r.person_id`,
        [device.id],
      );
      return rows;
    });
  }

  /** La foto de alguien de la lista del equipo, tal como la cargó la administración. */
  @Public()
  @Get('faces/:photoId')
  @Header('Cache-Control', 'no-store')
  async facePhoto(
    @Headers('x-device-key') key: string | undefined,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ): Promise<StreamableFile> {
    const content = await this.withDevice(key, async (tx, device) => {
      requireFaceTerminal(device);
      const { rows } = await tx.query<{ content: Buffer }>(
        `select ph.content from person_photos ph
          where ph.id = $1 and ph.id in (select r.photo_id from (${FACE_ROSTER('$2')}) r)`,
        [photoId, device.id],
      );
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException('Esa foto no va a este equipo.');
    return new StreamableFile(content, { type: 'image/jpeg', disposition: 'inline; filename="cara.jpg"' });
  }

  /** Lo que hizo el agente con el equipo: a quién cargó, a quién quitó y qué falló. */
  @Public()
  @Post('faces/report')
  async report(@Headers('x-device-key') key: string | undefined, @Body() body: unknown) {
    if (!parseDeviceKey(key)) throw new UnauthorizedException(INVALID_KEY);
    const { results } = parseBody(reportSchema, body);
    return this.withDevice(key, async (tx, device) => {
      requireFaceTerminal(device);
      const ids = [...new Set(results.map((r) => r.personId))];
      const found = await tx.query('select id from persons where id = any($1::uuid[])', [ids]);
      if (found.rows.length !== ids.length) {
        throw new BadRequestException('Hay personas que no son de este barrio: no se anotó nada.');
      }
      await saveFaceSyncs(tx, device, results, false);
      return { saved: results.length };
    });
  }
}
