import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { blankAsNull, documentNumber, optionalText, plate } from '../common/fields';
import { PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { curfewTime } from '../platform/access-rules';
import { PERSON_INSURANCE_UNTIL } from '../insurance/insurance-documents.controller';
import { faceTerminalsOf } from '../devices/face-roster';
import { PHOTO_SELECT } from './person-photo.controller';
import { PERSON_COLUMNS, PersonRow, READ, WRITE, isoDate, requireLot, toPerson } from './registry.controller';

// En una corrección cada campo es opcional: se cambia solo lo que llega. Un dato que llega vacío
// o nulo se borra. Qué campos llegaron sale del pedido (`sentFields`), no del resultado de zod.
const personPatch = z
  .object({
    fullName: z.string().trim().min(1).max(120).optional(),
    documentNumber: blankAsNull(documentNumber),
    birthDate: blankAsNull(isoDate),
    phone: optionalText(40),
    email: blankAsNull(z.string().trim().email().max(254)),
    curfewTime: curfewTime.optional(),
  })
  .strict();
const PERSON_FIELDS = {
  fullName: 'full_name',
  documentNumber: 'document_number',
  birthDate: 'birth_date',
  phone: 'phone',
  email: 'email',
  curfewTime: 'curfew_time',
};

const linkPatch = z.object({ validFrom: blankAsNull(isoDate), validUntil: blankAsNull(isoDate) }).strict();
const LINK_FIELDS = { validFrom: 'valid_from', validUntil: 'valid_until' };

const vehiclePatch = z
  .object({ plate: plate.optional(), brand: optionalText(40), model: optionalText(40), color: optionalText(40) })
  .strict();
const VEHICLE_FIELDS = { plate: 'plate', brand: 'brand', model: 'model', color: 'color' };

const petPatch = z
  .object({ name: z.string().trim().min(1).max(60).optional(), species: optionalText(40), notes: optionalText(300) })
  .strict();
const PET_FIELDS = { name: 'name', species: 'species', notes: 'notes' };

const PERSON_NOT_FOUND = 'La persona no existe en este barrio';
const VEHICLE_NOT_FOUND = 'El vehículo no existe en este barrio';
const PET_NOT_FOUND = 'Esa mascota no existe en esta UF';
const LINK_NOT_FOUND = 'Ese vínculo no existe en esta UF';
const PERSON_HAS_HISTORY =
  'Esa persona tiene movimientos, consultas o invitaciones registradas y no se puede borrar. Para que deje de figurar, quitala de sus UF.';
const PERSON_HAS_ACCOUNT = 'Esa persona tiene una cuenta del portal. Quitale primero el acceso desde Usuarios.';

/** Los campos que el pedido trae, en el orden en que están definidos. Sin ninguno no hay nada que cambiar. */
function sentFields<F extends Record<string, string>>(fields: F, body: unknown): (keyof F & string)[] {
  const sent = Object.keys(fields).filter((field) => typeof body === 'object' && body !== null && field in body);
  if (sent.length === 0) throw new BadRequestException('Indicá al menos un dato para cambiar');
  return sent;
}

/** `set` de un update con solo las columnas pedidas. Los nombres de columna salen de una lista fija. */
function assignments(fields: Record<string, string>, sent: string[], values: Record<string, unknown>, params: unknown[]): string {
  return sent.map((field) => `${fields[field]} = $${params.push(values[field] ?? null)}`).join(', ');
}

const invalid = (field: string, message: string) =>
  new BadRequestException({ message: 'Datos inválidos', errors: [{ field, message }] });

/**
 * Correcciones y bajas del padrón. Lo que ya quedó registrado en la guardia no cambia: cada
 * movimiento guarda su propia copia del nombre, el documento y la patente.
 */
@Controller('communities/:communityId')
export class RegistryEditController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  // ---- Personas ----

  @Get('persons/:personId')
  async getPerson(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ) {
    await this.access.assertAny(user, READ, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<PersonRow & { has_account: boolean; insurance_until: string | null; lots: unknown[] }>(
        `select ${PERSON_COLUMNS}, user_id is not null as has_account,
                ${PERSON_INSURANCE_UNTIL('persons.id')} as insurance_until,
                coalesce(
                  (select json_agg(json_build_object('lotId', l.id, 'code', l.code, 'kind', k.kind) order by l.code, k.kind)
                     from lot_links k join lots l on l.id = k.lot_id
                    where k.person_id = persons.id),
                  '[]'::json) as lots
           from persons where id = $1`,
        [personId],
      );
      if (!rows[0]) throw new NotFoundException(PERSON_NOT_FOUND);
      const photo = (await tx.query(`${PHOTO_SELECT} where ph.person_id = $1`, [personId])).rows[0] ?? null;
      return {
        ...toPerson(rows[0]),
        // Hasta cuándo tiene seguro, según los archivos cargados.
        insuranceUntil: rows[0].insurance_until,
        photo,
        faceTerminals: await faceTerminalsOf(tx, personId),
        lots: rows[0].lots,
        hasAccount: rows[0].has_account,
      };
    });
  }

  @Patch('persons/:personId')
  async updatePerson(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(personPatch, body);
    const fields = sentFields(PERSON_FIELDS, body);
    return this.write(communityId, 'Ya existe una persona con ese documento en el barrio', async (tx) => {
      const params: unknown[] = [personId];
      const { rows } = await tx.query<PersonRow>(
        `update persons set ${assignments(PERSON_FIELDS, fields, input, params)} where id = $1 returning ${PERSON_COLUMNS}`,
        params,
      );
      if (!rows[0]) throw new NotFoundException(PERSON_NOT_FOUND);
      // Qué se corrigió, sin los valores: la auditoría no junta datos personales.
      await writeAudit(tx, { actorUserId: user.id, communityId, action: 'person.update', entity: 'person', entityId: personId, detail: { fields } });
      return toPerson(rows[0]);
    });
  }

  /**
   * Borra a una persona cargada por error. Quien ya tiene historia en la guardia o una cuenta no
   * se borra: se la quita de sus UF y deja de figurar como residente.
   */
  @Delete('persons/:personId')
  @HttpCode(204)
  async deletePerson(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ): Promise<void> {
    await this.access.assert(user, WRITE, communityId);
    try {
      await this.db.withCommunity(communityId, async (tx) => {
        const found = await tx.query<{ full_name: string; user_id: string | null }>(
          'select full_name, user_id from persons where id = $1 for update',
          [personId],
        );
        if (!found.rows[0]) throw new NotFoundException(PERSON_NOT_FOUND);
        if (found.rows[0].user_id) throw new ConflictException(PERSON_HAS_ACCOUNT);
        // Un vehículo que también es de la UF queda en la UF; el que era solo suyo se va con ella.
        await tx.query('update vehicles set person_id = null where person_id = $1 and lot_id is not null', [personId]);
        const gone = await tx.query<{ links: number; vehicles: number }>(
          `select (select count(*)::int from lot_links where person_id = $1) as links,
                  (select count(*)::int from vehicles where person_id = $1) as vehicles`,
          [personId],
        );
        await tx.query('delete from persons where id = $1', [personId]);
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'person.delete',
          entity: 'person',
          entityId: personId,
          detail: { fullName: found.rows[0].full_name, ...gone.rows[0] },
        });
      });
    } catch (err) {
      // Movimientos, consultas e invitaciones apuntan a la persona y la base no deja dejarlos huérfanos.
      if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) throw new ConflictException(PERSON_HAS_HISTORY);
      throw err;
    }
  }

  // ---- Vínculo con la UF ----

  @Patch('lots/:lotId/residents/:linkId')
  async updateResident(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(linkPatch, body);
    const fields = sentFields(LINK_FIELDS, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const current = await tx.query<{ kind: string; validFrom: string | null; validUntil: string | null }>(
        `select kind, to_char(valid_from, 'YYYY-MM-DD') as "validFrom", to_char(valid_until, 'YYYY-MM-DD') as "validUntil"
           from lot_links where id = $1 and lot_id = $2 for update`,
        [linkId, lotId],
      );
      if (!current.rows[0]) throw new NotFoundException(LINK_NOT_FOUND);
      const next = { ...current.rows[0] };
      for (const field of fields) next[field] = input[field];
      if (next.kind === 'tenant' && next.validUntil === null) {
        throw invalid('validUntil', 'Un inquilino necesita fecha de fin del alquiler');
      }
      if (next.validFrom && next.validUntil && next.validFrom > next.validUntil) {
        throw invalid('validUntil', 'La fecha de fin no puede ser anterior a la de inicio');
      }
      const { rows } = await tx.query<{ personId: string }>(
        `update lot_links set valid_from = $2, valid_until = $3 where id = $1
         returning id as "linkId", person_id as "personId", kind,
                   to_char(valid_from, 'YYYY-MM-DD') as "validFrom", to_char(valid_until, 'YYYY-MM-DD') as "validUntil"`,
        [linkId, next.validFrom, next.validUntil],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'resident.update',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: rows[0].personId, kind: next.kind, validFrom: next.validFrom, validUntil: next.validUntil },
      });
      return rows[0];
    });
  }

  // ---- Vehículos ----

  @Patch('vehicles/:vehicleId')
  async updateVehicle(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(vehiclePatch, body);
    const fields = sentFields(VEHICLE_FIELDS, body);
    return this.write(communityId, 'Esa patente ya está registrada en el barrio', async (tx) => {
      const params: unknown[] = [vehicleId];
      const { rows } = await tx.query<{ id: string; plate: string }>(
        `update vehicles set ${assignments(VEHICLE_FIELDS, fields, input, params)} where id = $1 returning id, plate, brand, model, color`,
        params,
      );
      if (!rows[0]) throw new NotFoundException(VEHICLE_NOT_FOUND);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'vehicle.update',
        entity: 'vehicle',
        entityId: vehicleId,
        detail: { plate: rows[0].plate, fields },
      });
      return rows[0];
    });
  }

  @Delete('vehicles/:vehicleId')
  @HttpCode(204)
  async deleteVehicle(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
  ): Promise<void> {
    await this.access.assert(user, WRITE, communityId);
    await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ plate: string }>('delete from vehicles where id = $1 returning plate', [vehicleId]);
      if (!rows[0]) throw new NotFoundException(VEHICLE_NOT_FOUND);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'vehicle.delete',
        entity: 'vehicle',
        entityId: vehicleId,
        detail: { plate: rows[0].plate },
      });
    });
  }

  // ---- Mascotas ----

  @Patch('lots/:lotId/pets/:petId')
  async updatePet(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('petId', ParseUUIDPipe) petId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(petPatch, body);
    const fields = sentFields(PET_FIELDS, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireLot(tx, lotId);
      const params: unknown[] = [petId, lotId];
      const { rows } = await tx.query<{ id: string; name: string }>(
        `update pets set ${assignments(PET_FIELDS, fields, input, params)} where id = $1 and lot_id = $2 returning id, name, species, notes`,
        params,
      );
      if (!rows[0]) throw new NotFoundException(PET_NOT_FOUND);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'pet.update',
        entity: 'lot',
        entityId: lotId,
        detail: { name: rows[0].name, fields },
      });
      return rows[0];
    });
  }

  @Delete('lots/:lotId/pets/:petId')
  @HttpCode(204)
  async deletePet(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('petId', ParseUUIDPipe) petId: string,
  ): Promise<void> {
    await this.access.assert(user, WRITE, communityId);
    await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ name: string }>('delete from pets where id = $1 and lot_id = $2 returning name', [petId, lotId]);
      if (!rows[0]) throw new NotFoundException(PET_NOT_FOUND);
      await writeAudit(tx, { actorUserId: user.id, communityId, action: 'pet.delete', entity: 'lot', entityId: lotId, detail: { name: rows[0].name } });
    });
  }

  /** Corre una escritura en el barrio y traduce un choque de unicidad a un 409 con mensaje claro. */
  private async write<T>(communityId: string, conflictMessage: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withCommunity(communityId, fn);
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(conflictMessage);
      throw err;
    }
  }
}
