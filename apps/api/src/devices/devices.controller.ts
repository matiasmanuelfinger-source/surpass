import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { requireOpenShift } from '../guard/guard-data';
import { NOT_A_READER, queueOpen, requireChannel } from './barrier-relay';
import { newDeviceKey } from './device-keys';
import { DeviceSecrets } from './device-secrets';
import { AnyDeviceKind, DeviceRow, processRead } from './device-reads';
import { FACE_STATUS, FaceStatusRow, FaceSummary, saveFaceSyncs, summarize } from './face-roster';

/** El equipo como está en la base. */
type StoredDevice = Omit<DeviceRow, 'kind' | 'direction'> & {
  kind: AnyDeviceKind;
  direction: 'entry' | 'exit' | null;
  channel_names: string[] | null;
  retired_at: Date | null;
};

/** Un equipo que lee: una cámara, un facial o un lector. El relé no lee. */
function asReader(device: StoredDevice): DeviceRow {
  if (device.kind === 'barrier_relay' || device.direction === null) throw new ConflictException(NOT_A_READER);
  return { ...device, kind: device.kind, direction: device.direction };
}

async function faceStatus(tx: Tx, deviceId: string): Promise<FaceStatusRow[]> {
  const { rows } = await tx.query<FaceStatusRow>(`${FACE_STATUS('$1')} order by 2, 1`, [deviceId]);
  return rows;
}

/**
 * Dónde está el equipo en la red del barrio y cómo se entra. La clave del aparato: si no llega,
 * queda la que estaba; vacía, se borra.
 */
const connectionFields = {
  host: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/,
      'Escribí la IP o el nombre del equipo, sin http:// ni espacios',
    )
    .nullish()
    .transform((v) => v ?? null),
  port: z
    .number()
    .int()
    .min(1, 'El puerto va de 1 a 65535')
    .max(65535, 'El puerto va de 1 a 65535')
    .nullish()
    .transform((v) => v ?? null),
  username: optionalText(64),
  password: z.string().max(128).nullish(),
  model: optionalText(80),
  serialNumber: optionalText(80),
};
const connectionSchema = z.object(connectionFields).strict();
const SHELLY_IS_RELAY = 'Shelly es solo para los relés de barrera, y un relé de barrera es siempre Shelly';
const CHANNEL_NAMES = 'Poné el nombre de cada barrera que maneja el relé, de una a tres';
const relayChannel = z.number().int().min(1).max(3);
const deviceSchema = z
  .object({
    guardPostId: z.string().uuid().nullish().transform((v) => v ?? null),
    sectorId: z.string().uuid().nullish().transform((v) => v ?? null),
    name: z.string().trim().min(1).max(80),
    brand: z.enum(['zkteco', 'dahua', 'hikvision', 'shelly']),
    kind: z.enum(['plate_camera', 'face_terminal', 'tag_reader', 'barrier_relay']),
    direction: z
      .enum(['entry', 'exit'])
      .nullish()
      .transform((v) => v ?? null),
    /** Solo un relé de barrera: el nombre de la barrera de cada canal, en orden. */
    channelNames: z
      .array(z.string().trim().min(1, CHANNEL_NAMES).max(40, 'El nombre de cada barrera va hasta 40 letras'))
      .min(1, CHANNEL_NAMES)
      .max(3, CHANNEL_NAMES)
      .nullish()
      .transform((v) => v ?? null),
    /** Qué canal de qué relé abre la barrera de este equipo. */
    relayDeviceId: z.string().uuid().nullish().transform((v) => v ?? null),
    relayChannel: relayChannel.nullish().transform((v) => v ?? null),
    ...connectionFields,
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.guardPostId === null) === (v.sectorId === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['guardPostId'],
        message: 'Elegí dónde va el equipo: en un puesto del acceso o en un sector, uno de los dos',
      });
    }
    const isRelay = v.kind === 'barrier_relay';
    if ((v.brand === 'shelly') !== isRelay) ctx.addIssue({ code: 'custom', path: ['brand'], message: SHELLY_IS_RELAY });
    if (isRelay) {
      if (v.channelNames === null) ctx.addIssue({ code: 'custom', path: ['channelNames'], message: CHANNEL_NAMES });
      if (v.direction !== null) {
        ctx.addIssue({ code: 'custom', path: ['direction'], message: 'Un relé de barrera no mira un sentido: abre' });
      }
    } else {
      if (v.direction === null) {
        ctx.addIssue({ code: 'custom', path: ['direction'], message: 'Elegí si el equipo mira la entrada o la salida' });
      }
      if (v.channelNames !== null) {
        ctx.addIssue({ code: 'custom', path: ['channelNames'], message: 'Solo un relé de barrera lleva canales' });
      }
    }
    if ((v.relayDeviceId === null) !== (v.relayChannel === null)) {
      ctx.addIssue({ code: 'custom', path: ['relayChannel'], message: 'Elegí el relé y el canal que abre la barrera' });
    }
  });
const wireSchema = z
  .object({
    relayDeviceId: z.string().uuid().nullable(),
    relayChannel: relayChannel.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine((v) => v.relayDeviceId === null || v.relayChannel !== null, {
    path: ['relayChannel'],
    message: 'Elegí qué canal del relé abre la barrera',
  });
type Connection = z.infer<typeof connectionSchema>;
const simulateSchema = z.object({ value: z.string().trim().min(1).max(64) });
const openSchema = z.object({ reason: z.string().trim().min(1).max(200), channel: z.number().int().optional() });
const tagNumber = z
  .string()
  .transform((v) => v.replace(/[\s.:-]/g, '').toUpperCase())
  .refine((v) => /^[0-9A-F]{4,32}$/.test(v), 'TAG inválido: van números y letras de la A a la F');
const tagSchema = z.object({ tagNumber });
const tagByPlateSchema = z.object({ tagNumber, plate });

/** Datos de conexión que ve soporte. Nunca lleva la clave del aparato, solo si tiene una. */
const CONNECTION_JSON = `json_build_object('host', d.host, 'port', d.port, 'username', d.username, 'model', d.model,
         'serialNumber', d.serial_number, 'hasPassword', d.password_sealed is not null)`;

/** Equipo tal como lo ve la administración. Nunca lleva la clave del agente ni su huella. */
/** Sin noticias del agente por más de esto, el equipo figura sin conexión. */
const AGENT_OFFLINE_AFTER_SECONDS = 120;

const DEVICE_SELECT = `
  select d.id, d.name, d.brand, d.kind, d.direction, d.guard_post_id as "guardPostId", gp.name as "guardPostName",
         g.name as "gateName", d.sector_id as "sectorId", s.name as "sectorName", d.created_at as "createdAt", d.retired_at as "retiredAt",
         (select json_build_object('value', r.value, 'decision', r.decision, 'readAt', r.read_at)
            from device_reads r where r.device_id = d.id order by r.read_at desc limit 1) as "lastRead",
         d.channel_names as "channelNames",
         d.agent_seen_at as "agentSeenAt",
         coalesce(d.agent_seen_at > now() - interval '${AGENT_OFFLINE_AFTER_SECONDS} seconds', false) as "agentOnline",
         case when d.relay_device_id is null then null
              else json_build_object('deviceId', rd.id, 'deviceName', rd.name, 'channel', d.relay_channel,
                                     'channelName', rd.channel_names[d.relay_channel]) end as relay,
         ${CONNECTION_JSON} as connection
    from devices d
    left join devices rd on rd.id = d.relay_device_id
    left join guard_posts gp on gp.id = d.guard_post_id
    left join gates g on g.id = gp.gate_id
    left join sectors s on s.id = d.sector_id`;

const READ_SELECT = `
  select r.id, r.value, r.decision, r.reason, r.full_name as "fullName", l.code as "lotCode", r.read_at as "readAt",
         r.movement_id as "movementId", r.simulated, d.id as "deviceId", d.name as "deviceName", d.kind, d.direction,
         (select json_build_object('movementId', a.movement_id, 'fullName', m.full_name, 'byName', u.full_name, 'at', a.created_at)
            from device_read_assists a join movements m on m.id = a.movement_id join users u on u.id = a.user_id
           where a.read_id = r.id) as assisted
    from device_reads r
    join devices d on d.id = r.device_id
    left join lots l on l.id = r.lot_id`;

const TAG_SELECT = `
  select t.id, t.tag_number as "tagNumber", t.vehicle_id as "vehicleId", v.plate, p.full_name as "fullName",
         l.code as "lotCode", t.created_at as "createdAt"
    from vehicle_tags t
    join vehicles v on v.id = t.vehicle_id
    left join persons p on p.id = v.person_id
    left join lots l on l.id = v.lot_id`;

/**
 * Equipos del acceso: soporte los da de alta en cada puesto con sus datos de conexión; la
 * administración y el jefe de seguridad los ven, y la administración asigna los TAG. El guardia
 * de turno ve lo que leen sus equipos y abre la barrera a mano cuando hace falta.
 */
@Controller('communities/:communityId')
export class DevicesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly secrets: DeviceSecrets,
  ) {}

  private async requireDevice(tx: Tx, deviceId: string): Promise<StoredDevice> {
    const { rows } = await tx.query<StoredDevice>('select * from devices where id = $1', [deviceId]);
    if (!rows[0]) throw new NotFoundException('El equipo no existe en este barrio');
    return rows[0];
  }

  /**
   * El relé que abre la barrera de un equipo: un relé en servicio, del mismo puesto o sector, y
   * con ese canal. Un relé no se cablea a otro.
   */
  private async requireRelayFor(
    tx: Tx,
    target: { kind: string; guard_post_id: string | null; sector_id: string | null },
    relayDeviceId: string,
    channel: number,
  ): Promise<void> {
    if (target.kind === 'barrier_relay') throw new ConflictException('Un relé de barrera no se cablea a otro relé.');
    const { rows } = await tx.query<StoredDevice>('select * from devices where id = $1', [relayDeviceId]);
    const relay = rows[0];
    if (!relay) throw new NotFoundException('El relé no existe en este barrio');
    if (relay.kind !== 'barrier_relay' || !relay.channel_names) {
      throw new ConflictException('Ese equipo no es un relé de barrera.');
    }
    if (relay.retired_at) throw new ConflictException('Ese relé está dado de baja.');
    if (relay.guard_post_id !== target.guard_post_id || relay.sector_id !== target.sector_id) {
      throw new ConflictException('El relé tiene que estar en el mismo puesto o sector que el equipo.');
    }
    requireChannel(relay.channel_names, channel);
  }

  private async deviceById(tx: Tx, id: string) {
    return (await tx.query(`${DEVICE_SELECT} where d.id = $1`, [id])).rows[0];
  }

  @Get('devices')
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    const granted = await this.access.assertAny(user, ['devices.manage', 'devices.view'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const listed = await tx.query<{ id: string; kind: string; connection?: unknown; faces?: FaceSummary | null }>(
        `${DEVICE_SELECT} order by d.retired_at nulls first, g.name, gp.name, d.name`,
      );
      const rows = listed.rows;
      // Cada facial dice cuántas fotos tiene cargadas de las que le tocan.
      for (const row of rows) {
        row.faces = row.kind === 'face_terminal' ? summarize(await faceStatus(tx, row.id)) : null;
      }
      // Dónde está cada equipo y con qué usuario se entra lo ve solo soporte.
      return granted.has('devices.manage') ? rows : rows.map(({ connection: _hidden, ...row }) => row);
    });
  }

  /** Lo que se audita de la conexión: nunca la clave, solo si cambió. */
  private connectionDetail(input: Connection) {
    return {
      host: input.host,
      port: input.port,
      username: input.username,
      model: input.model,
      serialNumber: input.serialNumber,
    };
  }

  @Post('devices')
  async create(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    const input = parseBody(deviceSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      if (input.guardPostId) {
        const post = await tx.query('select 1 from guard_posts where id = $1 and retired_at is null', [
          input.guardPostId,
        ]);
        if (!post.rows[0]) throw new NotFoundException('El puesto no existe en este barrio');
      } else {
        const sector = await tx.query('select 1 from sectors where id = $1 and retired_at is null', [input.sectorId]);
        if (!sector.rows[0]) throw new NotFoundException('El sector no existe en este barrio');
      }
      if (input.relayDeviceId && input.relayChannel) {
        await this.requireRelayFor(
          tx,
          { kind: input.kind, guard_post_id: input.guardPostId, sector_id: input.sectorId },
          input.relayDeviceId,
          input.relayChannel,
        );
      }
      const id = (await tx.query<{ id: string }>('select gen_random_uuid() as id')).rows[0].id;
      const { key, hash } = newDeviceKey(communityId, id);
      const sealed = input.password ? this.secrets.seal(communityId, id, input.password) : null;
      await tx.query(
        `insert into devices (id, community_id, guard_post_id, name, brand, kind, direction, key_hash, created_by,
                              host, port, username, password_sealed, model, serial_number, sector_id,
                              channel_names, relay_device_id, relay_channel)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          id,
          communityId,
          input.guardPostId,
          input.name,
          input.brand,
          input.kind,
          input.direction,
          hash,
          user.id,
          input.host,
          input.port,
          input.username,
          sealed,
          input.model,
          input.serialNumber,
          input.sectorId,
          input.channelNames,
          input.relayDeviceId,
          input.relayChannel,
        ],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.create',
        entity: 'device',
        entityId: id,
        detail: {
          name: input.name,
          ...(input.sectorId ? { sectorId: input.sectorId } : {}),
          brand: input.brand,
          kind: input.kind,
          direction: input.direction,
          ...(input.channelNames ? { channelNames: input.channelNames } : {}),
          ...(input.relayDeviceId ? { relayDeviceId: input.relayDeviceId, relayChannel: input.relayChannel } : {}),
          ...this.connectionDetail(input),
        },
      });
      return { ...(await this.deviceById(tx, id)), key };
    });
  }

  @Post('devices/:deviceId/new-key')
  async newKey(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await this.requireDevice(tx, deviceId);
      const { key, hash } = newDeviceKey(communityId, deviceId);
      await tx.query('update devices set key_hash = $2 where id = $1', [deviceId, hash]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.new_key',
        entity: 'device',
        entityId: deviceId,
      });
      return { ...(await this.deviceById(tx, deviceId)), key };
    });
  }

  /** Corrige dónde está el equipo y cómo se entra. La clave del aparato queda si no se manda. */
  @Post('devices/:deviceId/connection')
  async configure(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    const input = parseBody(connectionSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await this.requireDevice(tx, deviceId);
      const passwordChanged = input.password !== undefined;
      const sealed = input.password ? this.secrets.seal(communityId, deviceId, input.password) : null;
      await tx.query(
        `update devices set host = $2, port = $3, username = $4, model = $5, serial_number = $6,
                password_sealed = case when $7 then $8 else password_sealed end
          where id = $1`,
        [deviceId, input.host, input.port, input.username, input.model, input.serialNumber, passwordChanged, sealed],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.configure',
        entity: 'device',
        entityId: deviceId,
        detail: { deviceId, ...this.connectionDetail(input), passwordChanged },
      });
      return this.deviceById(tx, deviceId);
    });
  }

  /** Qué canal de qué relé abre la barrera de este equipo. Sin relé, la orden va al equipo. */
  @Post('devices/:deviceId/relay')
  async wire(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    const { relayDeviceId, relayChannel } = parseBody(wireSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const device = await this.requireDevice(tx, deviceId);
      if (relayDeviceId && relayChannel) await this.requireRelayFor(tx, device, relayDeviceId, relayChannel);
      const channel = relayDeviceId ? relayChannel : null;
      await tx.query('update devices set relay_device_id = $2, relay_channel = $3 where id = $1', [
        deviceId,
        relayDeviceId,
        channel,
      ]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.wire',
        entity: 'device',
        entityId: deviceId,
        detail: { deviceId, relayDeviceId, relayChannel: channel },
      });
      return this.deviceById(tx, deviceId);
    });
  }

  @Post('devices/:deviceId/retire')
  async retire(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const device = await this.requireDevice(tx, deviceId);
      if (device.retired_at) throw new ConflictException('El equipo ya está dado de baja.');
      const wired = await tx.query('select 1 from devices where relay_device_id = $1 limit 1', [deviceId]);
      if (wired.rows[0]) {
        throw new ConflictException(
          'Hay equipos que abren su barrera con este relé: primero conectalos a otro o desconectalos.',
        );
      }
      await tx.query('update devices set retired_at = now(), retired_by = $2 where id = $1', [deviceId, user.id]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.retire',
        entity: 'device',
        entityId: deviceId,
      });
      return this.deviceById(tx, deviceId);
    });
  }

  @Post('devices/:deviceId/reactivate')
  async reactivate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const device = await this.requireDevice(tx, deviceId);
      if (!device.retired_at) throw new ConflictException('El equipo ya está en servicio.');
      await tx.query('update devices set retired_at = null, retired_by = null where id = $1', [deviceId]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.reactivate',
        entity: 'device',
        entityId: deviceId,
      });
      return this.deviceById(tx, deviceId);
    });
  }

  /** Simula lo que leería el equipo: sirve para probar sin el equipo, y decide igual que con él. */
  @Post('devices/:deviceId/simulate')
  async simulate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    const { value } = parseBody(simulateSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const device = await this.requireDevice(tx, deviceId);
      if (device.retired_at) throw new ConflictException('El equipo está dado de baja.');
      const result = await processRead(tx, asReader(device), value, { simulated: true });
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.simulate',
        entity: 'device',
        entityId: deviceId,
        detail: { deviceId, value, decision: result.decision },
      });
      return result;
    });
  }

  /** Cómo está cada persona en un terminal facial: cargada, pendiente, con error o por quitar. */
  @Get('devices/:deviceId/faces')
  async faces(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ) {
    await this.access.assertAny(user, ['devices.manage', 'devices.view'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const device = await this.requireDevice(tx, deviceId);
      if (device.kind !== 'face_terminal') throw new ConflictException('Este equipo no es un terminal facial.');
      const people = await faceStatus(tx, deviceId);
      return { summary: summarize(people), people };
    });
  }

  /**
   * Hace de agente con un facial: anota como cargado todo lo pendiente o con error y como quitado
   * lo que sobra. Sirve para probar sin el equipo; queda marcado como simulado.
   */
  @Post('devices/:deviceId/faces/simulate')
  async simulateFaces(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ) {
    await this.access.assert(user, 'devices.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const device = await this.requireDevice(tx, deviceId);
      if (device.retired_at) throw new ConflictException('El equipo está dado de baja.');
      if (device.kind !== 'face_terminal') throw new ConflictException('Este equipo no es un terminal facial.');
      const todo = (await faceStatus(tx, deviceId)).filter((p) => p.state !== 'loaded');
      await saveFaceSyncs(
        tx,
        asReader(device),
        todo.map((p) => ({
          personId: p.personId,
          photoId: p.state === 'remove' ? null : p.photoId,
          result: p.state === 'remove' ? 'removed' : 'loaded',
          message: null,
        })),
        true,
      );
      const facesLoaded = todo.filter((p) => p.state !== 'remove').length;
      const facesRemoved = todo.length - facesLoaded;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.faces_simulate',
        entity: 'device',
        entityId: deviceId,
        detail: { deviceId, facesLoaded, facesRemoved },
      });
      const people = await faceStatus(tx, deviceId);
      return { summary: summarize(people), people };
    });
  }

  // ---- TAG de los vehículos ----

  @Get('vehicle-tags')
  async tags(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'tags.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${TAG_SELECT} where t.removed_at is null order by l.code, v.plate`);
      return rows;
    });
  }

  @Post('vehicles/:vehicleId/tags')
  async addTag(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'tags.manage', communityId);
    const { tagNumber } = parseBody(tagSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const vehicle = await tx.query('select 1 from vehicles where id = $1', [vehicleId]);
      if (!vehicle.rows[0]) throw new NotFoundException('El vehículo no existe en este barrio');
      return this.assignTag(tx, user, communityId, vehicleId, tagNumber);
    });
  }

  /** Lo mismo, buscando el vehículo por su patente: así se asigna desde la pantalla de equipos. */
  @Post('vehicle-tags')
  async addTagByPlate(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'tags.manage', communityId);
    const { tagNumber, plate } = parseBody(tagByPlateSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      // La patente es única en el barrio.
      const { rows } = await tx.query<{ id: string }>('select id from vehicles where plate = $1', [plate]);
      if (rows.length === 0) throw new NotFoundException(`Ninguna UF tiene un vehículo con la patente ${plate}.`);
      return this.assignTag(tx, user, communityId, rows[0].id, tagNumber);
    });
  }

  private async assignTag(tx: Tx, user: AuthUser, communityId: string, vehicleId: string, tagNumber: string) {
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`tag:${communityId}:${tagNumber}`]);
    const taken = await tx.query<{ plate: string }>(
      `select v.plate from vehicle_tags t join vehicles v on v.id = t.vehicle_id
        where t.tag_number = $1 and t.removed_at is null`,
      [tagNumber],
    );
    if (taken.rows[0]) throw new ConflictException(`Ese TAG ya está asignado a la patente ${taken.rows[0].plate}.`);
    const { rows } = await tx.query<{ id: string }>(
      'insert into vehicle_tags (community_id, vehicle_id, tag_number, created_by) values ($1, $2, $3, $4) returning id',
      [communityId, vehicleId, tagNumber, user.id],
    );
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'vehicle_tag.add',
      entity: 'vehicle_tag',
      entityId: rows[0].id,
      detail: { vehicleId, tagNumber },
    });
    return (await tx.query(`${TAG_SELECT} where t.id = $1`, [rows[0].id])).rows[0];
  }

  @Post('vehicle-tags/:tagId/remove')
  async removeTag(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('tagId', ParseUUIDPipe) tagId: string,
  ) {
    await this.access.assert(user, 'tags.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ tag_number: string }>(
        'update vehicle_tags set removed_at = now(), removed_by = $2 where id = $1 and removed_at is null returning tag_number',
        [tagId, user.id],
      );
      if (!rows[0]) throw new NotFoundException('Ese TAG no está asignado en este barrio');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'vehicle_tag.remove',
        entity: 'vehicle_tag',
        entityId: tagId,
        detail: { tagNumber: rows[0].tag_number },
      });
      return { removed: true };
    });
  }

  // ---- Desde el puesto ----

  @Get('guard/devices')
  async guardDevices(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const { rows } = await tx.query(
        `${DEVICE_SELECT} where d.guard_post_id = $1 and d.retired_at is null order by d.direction, d.name`,
        [shift.guardPostId],
      );
      return rows;
    });
  }

  @Get('guard/device-reads')
  async guardReads(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const { rows } = await tx.query(
        `${READ_SELECT} where d.guard_post_id = $1 and r.read_at > now() - interval '12 hours'
          order by r.read_at desc, r.id desc limit 20`,
        [shift.guardPostId],
      );
      return rows;
    });
  }

  @Post('devices/:deviceId/open')
  async open(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { reason, channel } = parseBody(openSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const device = await this.requireDevice(tx, deviceId);
      if (device.guard_post_id !== shift.guardPostId || device.retired_at) {
        throw new ConflictException('Ese equipo es de otro puesto: solo lo abre quien tiene turno ahí.');
      }
      // Un relé abre la barrera que se elija; un equipo cableado abre por su canal del relé.
      const isRelay = device.kind === 'barrier_relay' && device.channel_names !== null;
      if (isRelay) {
        if (channel === undefined) throw new BadRequestException('Elegí qué barrera abrir.');
        requireChannel(device.channel_names ?? [], channel);
      }
      const commandId = await queueOpen(tx, {
        communityId,
        deviceId,
        reason,
        requestedBy: user.id,
        channel: isRelay ? channel : null,
      });
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.open',
        entity: 'device',
        entityId: deviceId,
        detail: { deviceId, reason, shiftId: shift.id, ...(isRelay ? { channel } : {}) },
      });
      return { commandId };
    });
  }
}
