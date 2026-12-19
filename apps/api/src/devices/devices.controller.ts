import {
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
import { plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { requireOpenShift } from '../guard/guard-data';
import { newDeviceKey } from './device-keys';
import { DeviceRow, processRead } from './device-reads';

const deviceSchema = z.object({
  guardPostId: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  brand: z.enum(['zkteco', 'dahua', 'hikvision']),
  kind: z.enum(['plate_camera', 'face_terminal', 'tag_reader']),
  direction: z.enum(['entry', 'exit']),
});
const simulateSchema = z.object({ value: z.string().trim().min(1).max(64) });
const openSchema = z.object({ reason: z.string().trim().min(1).max(200) });
const tagNumber = z
  .string()
  .transform((v) => v.replace(/[\s.:-]/g, '').toUpperCase())
  .refine((v) => /^[0-9A-F]{4,32}$/.test(v), 'TAG inválido: van números y letras de la A a la F');
const tagSchema = z.object({ tagNumber });
const tagByPlateSchema = z.object({ tagNumber, plate });

/** Equipo tal como lo ve la administración. Nunca lleva la clave ni su huella. */
const DEVICE_SELECT = `
  select d.id, d.name, d.brand, d.kind, d.direction, d.guard_post_id as "guardPostId", gp.name as "guardPostName",
         g.name as "gateName", d.created_at as "createdAt", d.retired_at as "retiredAt",
         (select json_build_object('value', r.value, 'decision', r.decision, 'readAt', r.read_at)
            from device_reads r where r.device_id = d.id order by r.read_at desc limit 1) as "lastRead"
    from devices d
    join guard_posts gp on gp.id = d.guard_post_id
    join gates g on g.id = gp.gate_id`;

const READ_SELECT = `
  select r.id, r.value, r.decision, r.reason, r.full_name as "fullName", l.code as "lotCode", r.read_at as "readAt",
         r.movement_id as "movementId", r.simulated, d.id as "deviceId", d.name as "deviceName", d.kind, d.direction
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
 * Equipos del acceso: la administración los da de alta en cada puesto y asigna los TAG; el
 * guardia de turno ve lo que leen sus equipos y abre la barrera a mano cuando hace falta.
 */
@Controller('communities/:communityId')
export class DevicesController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  private async requireDevice(tx: Tx, deviceId: string): Promise<DeviceRow & { retired_at: Date | null }> {
    const { rows } = await tx.query<DeviceRow & { retired_at: Date | null }>('select * from devices where id = $1', [
      deviceId,
    ]);
    if (!rows[0]) throw new NotFoundException('El equipo no existe en este barrio');
    return rows[0];
  }

  private async deviceById(tx: Tx, id: string) {
    return (await tx.query(`${DEVICE_SELECT} where d.id = $1`, [id])).rows[0];
  }

  @Get('devices')
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'devices.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${DEVICE_SELECT} order by d.retired_at nulls first, g.name, gp.name, d.name`);
      return rows;
    });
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
      const post = await tx.query('select 1 from guard_posts where id = $1 and retired_at is null', [
        input.guardPostId,
      ]);
      if (!post.rows[0]) throw new NotFoundException('El puesto no existe en este barrio');
      const id = (await tx.query<{ id: string }>('select gen_random_uuid() as id')).rows[0].id;
      const { key, hash } = newDeviceKey(communityId, id);
      await tx.query(
        `insert into devices (id, community_id, guard_post_id, name, brand, kind, direction, key_hash, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, communityId, input.guardPostId, input.name, input.brand, input.kind, input.direction, hash, user.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.create',
        entity: 'device',
        entityId: id,
        detail: { name: input.name, brand: input.brand, kind: input.kind, direction: input.direction },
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
      const result = await processRead(tx, device, value, { simulated: true });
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

  // ---- TAG de los vehículos ----

  @Get('vehicle-tags')
  async tags(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'devices.manage', communityId);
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
    await this.access.assert(user, 'devices.manage', communityId);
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
    await this.access.assert(user, 'devices.manage', communityId);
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
    await this.access.assert(user, 'devices.manage', communityId);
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
    const { reason } = parseBody(openSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const device = await this.requireDevice(tx, deviceId);
      if (device.guard_post_id !== shift.guardPostId || device.retired_at) {
        throw new ConflictException('Ese equipo es de otro puesto: solo lo abre quien tiene turno ahí.');
      }
      const { rows } = await tx.query<{ id: string }>(
        'insert into device_commands (community_id, device_id, reason, requested_by) values ($1, $2, $3, $4) returning id',
        [communityId, deviceId, reason, user.id],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'device.open',
        entity: 'device',
        entityId: deviceId,
        detail: { deviceId, reason, shiftId: shift.id },
      });
      return { commandId: rows[0].id };
    });
  }
}
