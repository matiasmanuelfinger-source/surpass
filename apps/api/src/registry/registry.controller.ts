import { curfewTime } from '../platform/access-rules';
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
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { documentNumber, optionalText, plate } from '../common/fields';
import { PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESIDENT_KINDS, linkIsCurrent, requireActiveLot } from '../guard/guard-data';
import { workState } from '../works/work-data';
import { normalizeDocumentNumber } from './normalize';

/** Quién puede consultar el padrón: administración y la guardia, que lo necesita para identificar. */
export const READ: Action[] = ['registry.manage', 'movements.view_all', 'movements.register'];
export const WRITE: Action = 'registry.manage';

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD');
const lotStatus = z.enum(['occupied', 'vacant', 'under_construction']);

const createLotSchema = z.object({
  code: z.string().trim().min(1).max(40),
  block: optionalText(40),
  status: lotStatus.default('occupied'),
  notes: optionalText(500),
});
const updateLotSchema = z
  .object({
    code: z.string().trim().min(1).max(40),
    block: optionalText(40),
    status: lotStatus,
    notes: optionalText(500),
    curfewTime,
    areaM2: z
      .number()
      .gt(0, 'La superficie tiene que ser más de 0 m².')
      .max(1_000_000, 'La superficie puede ser hasta 1.000.000 m².')
      .nullable(),
  })
  .partial();

const retireLotSchema = z.object({
  reason: z
    .string({ error: 'Contá por qué se da de baja' })
    .trim()
    .min(1, 'Contá por qué se da de baja')
    .max(300, 'El motivo puede tener hasta 300 letras'),
});

const createPersonSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  documentNumber: documentNumber.nullish().transform((v) => v ?? null),
  birthDate: isoDate.nullish().transform((v) => v ?? null),
  phone: optionalText(40),
  email: z.string().trim().email().max(254).nullish().transform((v) => v ?? null),
});

const addResidentSchema = z
  .object({
    personId: z.string().uuid(),
    kind: z.enum(['owner', 'cohabitant', 'tenant', 'employee', 'provider']),
    validFrom: isoDate.nullish().transform((v) => v ?? null),
    validUntil: isoDate.nullish().transform((v) => v ?? null),
  })
  .refine((v) => v.kind !== 'tenant' || v.validUntil !== null, {
    path: ['validUntil'],
    message: 'Un inquilino necesita fecha de fin del alquiler',
  })
  .refine((v) => !v.validFrom || !v.validUntil || v.validFrom <= v.validUntil, {
    path: ['validUntil'],
    message: 'La fecha de fin no puede ser anterior a la de inicio',
  });

const createVehicleSchema = z
  .object({
    plate,
    lotId: z.string().uuid().nullish().transform((v) => v ?? null),
    personId: z.string().uuid().nullish().transform((v) => v ?? null),
    brand: optionalText(40),
    model: optionalText(40),
    color: optionalText(40),
  })
  .refine((v) => v.lotId !== null || v.personId !== null, {
    path: ['lotId'],
    message: 'El vehículo tiene que estar asociado a una UF o a una persona',
  });

const createPetSchema = z.object({
  name: z.string().trim().min(1).max(60),
  species: optionalText(40),
  notes: optionalText(300),
});

interface LotRow {
  id: string;
  code: string;
  block: string | null;
  status: string;
  notes: string | null;
  retiredAt: string | null;
  retiredReason: string | null;
  mergedInto: string | null;
  mergedIntoCode: string | null;
  curfewTime: string | null;
  areaM2: number | null;
}
const LOT_COLUMNS = `id, code, block, status, notes, to_char(curfew_time, 'HH24:MI') as "curfewTime", area_m2::float8 as "areaM2", retired_at as "retiredAt", retired_reason as "retiredReason",
  merged_into as "mergedInto", (select m.code from lots m where m.id = lots.merged_into) as "mergedIntoCode"`;
const LOT_FIELDS = ['code', 'block', 'status', 'notes', 'curfewTime', 'areaM2'] as const;

export const PERSON_COLUMNS =
  "id, full_name, document_number, to_char(birth_date, 'YYYY-MM-DD') as birth_date, phone, email, to_char(curfew_time, 'HH24:MI') as curfew_time, trade, company, tax_id";
export interface PersonRow {
  id: string;
  full_name: string;
  document_number: string | null;
  birth_date: string | null;
  phone: string | null;
  email: string | null;
  curfew_time: string | null;
  trade: string | null;
  company: string | null;
  tax_id: string | null;
}
export const toPerson = (r: PersonRow) => ({
  id: r.id,
  fullName: r.full_name,
  documentNumber: r.document_number,
  birthDate: r.birth_date,
  phone: r.phone,
  email: r.email,
  // Toque de queda propio: desde qué hora no puede seguir adentro, si entra sin ser residente.
  curfewTime: r.curfew_time,
  // Ficha de terceros: qué tarea hace, para qué empresa y su CUIT.
  trade: r.trade,
  company: r.company,
  taxId: r.tax_id,
});

export async function requireLot(tx: Tx, lotId: string): Promise<LotRow> {
  const { rows } = await tx.query<LotRow>(`select ${LOT_COLUMNS} from lots where id = $1`, [lotId]);
  if (!rows[0]) throw new NotFoundException('La UF no existe en este barrio');
  return rows[0];
}

@Controller('communities/:communityId')
export class RegistryController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  // ---- UF ----

  @Post('lots')
  async createLot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(createLotSchema, body);
    return this.write(communityId, 'Ya existe una UF con ese código', async (tx) => {
      const { rows } = await tx.query<LotRow>(
        `insert into lots (community_id, code, block, status, notes) values ($1, $2, $3, $4, $5) returning ${LOT_COLUMNS}`,
        [communityId, input.code, input.block, input.status, input.notes],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'lot.create',
        entity: 'lot',
        entityId: rows[0].id,
        detail: { code: input.code },
      });
      return rows[0];
    });
  }

  @Get('lots')
  async listLots(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, READ, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      // El titular de hoy: el inquilino si la UF está alquilada, si no el propietario.
      const { rows } = await tx.query<LotRow & { resident_count: number; holder: unknown }>(
        `select l.id, l.code, l.block, l.status, l.notes, to_char(l.curfew_time, 'HH24:MI') as "curfewTime", l.area_m2::float8 as "areaM2", l.retired_at as "retiredAt", l.retired_reason as "retiredReason",
                l.merged_into as "mergedInto", (select m.code from lots m where m.id = l.merged_into) as "mergedIntoCode",
                (select count(*)::int from lot_links k where k.lot_id = l.id) as resident_count,
                (select json_build_object('fullName', p.full_name, 'phone', p.phone)
                   from lot_links k join persons p on p.id = k.person_id
                  where k.lot_id = l.id and k.kind in ('owner', 'tenant') and ${linkIsCurrent('k')}
                  order by k.kind = 'tenant' desc, k.valid_from desc nulls last, p.full_name
                  limit 1) as holder
           from lots l order by l.block nulls first, l.code`,
      );
      return rows.map(({ resident_count, holder, ...lot }) => ({ ...lot, residentCount: resident_count, holder }));
    });
  }

  @Get('lots/:lotId')
  async getLot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assertAny(user, READ, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const lot = await requireLot(tx, lotId);
      const residents = await tx.query(
        `select k.id as "linkId", p.id as "personId", p.full_name as "fullName",
                p.document_number as "documentNumber", p.email, p.phone, k.kind,
                to_char(p.curfew_time, 'HH24:MI') as "curfewTime",
                to_char(k.valid_from, 'YYYY-MM-DD') as "validFrom", to_char(k.valid_until, 'YYYY-MM-DD') as "validUntil",
                ${linkIsCurrent('k')} as current,
                -- Grupo familiar al que lo sumó su titular desde el portal.
                (select hp.full_name from lot_links h join persons hp on hp.id = h.person_id
                  where h.id = k.household_link_id) as "householdOf",
                k.household_link_id as "householdLinkId",
                -- Portal del propietario: si este vínculo le permite tenerlo y cómo está su cuenta.
                json_build_object(
                  'eligible', k.kind = any($2::text[]) and ${linkIsCurrent('k')},
                  'state', case when p.user_id is null then 'none'
                                when u.password_hash is null then 'pending' else 'active' end,
                  'userId', p.user_id) as portal
           from lot_links k join persons p on p.id = k.person_id
           left join users u on u.id = p.user_id
          where k.lot_id = $1
          order by array_position(array['owner', 'cohabitant', 'tenant', 'employee', 'provider'], k.kind),
                   lower(p.full_name), k.id`,
        [lotId, RESIDENT_KINDS],
      );
      const vehicles = await tx.query(
        'select id, plate, brand, model, color from vehicles where lot_id = $1 order by plate',
        [lotId],
      );
      const pets = await tx.query('select id, name, species, notes from pets where lot_id = $1 order by name', [lotId]);
      return { ...lot, residents: residents.rows, vehicles: vehicles.rows, pets: pets.rows };
    });
  }

  @Patch('lots/:lotId')
  async updateLot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(updateLotSchema, body);
    // Solo lo que llegó en el pedido: lo que no se manda queda como estaba.
    const changed = LOT_FIELDS.filter((field) => typeof body === 'object' && body !== null && field in body);
    if (changed.length === 0) throw new BadRequestException('Indicá al menos un dato para cambiar');
    return this.write(communityId, 'Ya existe una UF con ese código', async (tx) => {
      const current = await requireLot(tx, lotId);
      const next = { ...current };
      for (const field of changed) Object.assign(next, { [field]: input[field] ?? null });
      const { rows } = await tx.query<LotRow>(
        `update lots set code = $2, block = $3, status = $4, notes = $5, curfew_time = $6::time, area_m2 = $7
          where id = $1 returning ${LOT_COLUMNS}`,
        [lotId, next.code, next.block, next.status, next.notes, next.curfewTime, next.areaM2],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'lot.update',
        entity: 'lot',
        entityId: lotId,
        detail: {
          code: next.code,
          ...(next.code !== current.code ? { previousCode: current.code } : {}),
          changed: [...changed],
        },
      });
      return rows[0];
    });
  }

  /**
   * Dar de baja una UF entera: solo sin nadie vigente, sin saldo de expensas y sin obra en curso o
   * por empezar. No se borra: queda con su fecha y su motivo, y se reactiva.
   */
  @Post('lots/:lotId/retire')
  @HttpCode(200)
  async retireLot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const { reason } = parseBody(retireLotSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const lot = await requireLot(tx, lotId);
      await tx.query('select 1 from lots where id = $1 for update', [lotId]);
      if (lot.retiredAt) throw new ConflictException('La UF ya está dada de baja');
      const { rows: blockers } = await tx.query<{ people: number; balance: number; works: number }>(
        `select (select count(distinct k.person_id)::int from lot_links k where k.lot_id = $1 and ${linkIsCurrent('k')}) as people,
                (select coalesce(sum(e.amount), 0)::float8 from ledger_entries e where e.lot_id = $1) as balance,
                (select count(*)::int from works w where w.lot_id = $1 and ${workState('w')} in ('active', 'upcoming')) as works`,
        [lotId],
      );
      const { people, balance, works } = blockers[0];
      if (people > 0) {
        throw new ConflictException(
          people === 1
            ? 'La UF tiene 1 persona vigente. Quitala del padrón de la UF antes de darla de baja.'
            : `La UF tiene ${people} personas vigentes. Quitalas del padrón de la UF antes de darla de baja.`,
        );
      }
      if (balance !== 0) {
        throw new ConflictException('La UF tiene saldo de expensas. Dejala en cero antes de darla de baja.');
      }
      if (works > 0) {
        throw new ConflictException('La UF tiene una obra en curso. Dala por terminada antes de darla de baja.');
      }
      const { rows } = await tx.query<LotRow>(
        `update lots set retired_at = now(), retired_reason = $2 where id = $1 returning ${LOT_COLUMNS}`,
        [lotId, reason],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'lot.retire',
        entity: 'lot',
        entityId: lotId,
        detail: { code: lot.code, reason },
      });
      return rows[0];
    });
  }

  @Post('lots/:lotId/reactivate')
  @HttpCode(200)
  async reactivateLot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assert(user, WRITE, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const lot = await requireLot(tx, lotId);
      if (!lot.retiredAt) throw new ConflictException('La UF no está dada de baja');
      if (lot.mergedInto) throw new ConflictException(`La UF se unió a la UF ${lot.mergedIntoCode}: no se reactiva.`);
      const { rows } = await tx.query<LotRow>(
        `update lots set retired_at = null, retired_reason = null where id = $1 returning ${LOT_COLUMNS}`,
        [lotId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'lot.reactivate',
        entity: 'lot',
        entityId: lotId,
        detail: { code: lot.code },
      });
      return rows[0];
    });
  }

  // ---- Personas ----

  @Post('persons')
  async createPerson(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(createPersonSchema, body);
    return this.write(communityId, 'Ya existe una persona con ese documento en el barrio', async (tx) => {
      const { rows } = await tx.query<PersonRow>(
        `insert into persons (community_id, full_name, document_number, birth_date, phone, email)
         values ($1, $2, $3, $4, $5, $6) returning ${PERSON_COLUMNS}`,
        [communityId, input.fullName, input.documentNumber, input.birthDate, input.phone, input.email],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'person.create',
        entity: 'person',
        entityId: rows[0].id,
      });
      return toPerson(rows[0]);
    });
  }

  /** Busca por parte del nombre o por comienzo del documento. Devuelve hasta 50 personas con sus UF. */
  @Get('persons')
  async searchPersons(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query('search') search?: string,
  ) {
    await this.access.assertAny(user, READ, communityId);
    const term = (search ?? '').trim();
    const asDocument = normalizeDocumentNumber(term);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<PersonRow & { lots: { lotId: string; code: string; kind: string }[] }>(
        `select ${PERSON_COLUMNS},
                coalesce(
                  (select json_agg(json_build_object('lotId', l.id, 'code', l.code, 'kind', k.kind) order by l.code, k.kind)
                     from lot_links k join lots l on l.id = k.lot_id
                    where k.person_id = persons.id),
                  '[]'::json) as lots
           from persons
          where merged_into is null
            and ($1 = ''
             or position(lower($1) in lower(full_name)) > 0
             or ($2 <> '' and document_number like $2 || '%'))
          order by lower(full_name), id limit 50`,
        [term, asDocument],
      );
      return rows.map((row) => ({ ...toPerson(row), lots: row.lots }));
    });
  }

  // ---- Vínculos con la UF ----

  @Post('lots/:lotId/residents')
  async addResident(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(addResidentSchema, body);
    return this.write(communityId, 'Esa persona ya tiene ese vínculo con la UF', async (tx) => {
      await requireActiveLot(tx, lotId);
      const person = await tx.query('select 1 from persons where id = $1', [input.personId]);
      if (!person.rows[0]) throw new NotFoundException('La persona no existe en este barrio');
      const { rows } = await tx.query(
        `insert into lot_links (community_id, lot_id, person_id, kind, valid_from, valid_until)
         values ($1, $2, $3, $4, $5, $6)
         returning id as "linkId", person_id as "personId", kind,
                   to_char(valid_from, 'YYYY-MM-DD') as "validFrom", to_char(valid_until, 'YYYY-MM-DD') as "validUntil"`,
        [communityId, lotId, input.personId, input.kind, input.validFrom, input.validUntil],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'resident.add',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: input.personId, kind: input.kind },
      });
      return rows[0];
    });
  }

  @Delete('lots/:lotId/residents/:linkId')
  @HttpCode(204)
  async removeResident(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ): Promise<void> {
    await this.access.assert(user, WRITE, communityId);
    await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ person_id: string; kind: string }>(
        'delete from lot_links where id = $1 and lot_id = $2 returning person_id, kind',
        [linkId, lotId],
      );
      if (!rows[0]) throw new NotFoundException('Ese vínculo no existe en esta UF');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'resident.remove',
        entity: 'lot',
        entityId: lotId,
        detail: { personId: rows[0].person_id, kind: rows[0].kind },
      });
    });
  }

  // ---- Vehículos y mascotas ----

  @Post('vehicles')
  async createVehicle(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(createVehicleSchema, body);
    return this.write(communityId, 'Esa patente ya está registrada en el barrio', async (tx) => {
      if (input.lotId) await requireActiveLot(tx, input.lotId);
      if (input.personId) {
        const person = await tx.query('select 1 from persons where id = $1', [input.personId]);
        if (!person.rows[0]) throw new NotFoundException('La persona no existe en este barrio');
      }
      const { rows } = await tx.query<{ id: string }>(
        `insert into vehicles (community_id, lot_id, person_id, plate, brand, model, color)
         values ($1, $2, $3, $4, $5, $6, $7) returning id, plate, brand, model, color`,
        [communityId, input.lotId, input.personId, input.plate, input.brand, input.model, input.color],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'vehicle.create',
        entity: 'vehicle',
        entityId: rows[0].id,
        detail: { plate: input.plate },
      });
      return rows[0];
    });
  }

  @Post('lots/:lotId/pets')
  async createPet(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(createPetSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      await requireActiveLot(tx, lotId);
      const { rows } = await tx.query<{ id: string }>(
        'insert into pets (community_id, lot_id, name, species, notes) values ($1, $2, $3, $4, $5) returning id, name, species, notes',
        [communityId, lotId, input.name, input.species, input.notes],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'pet.create',
        entity: 'lot',
        entityId: lotId,
        detail: { name: input.name },
      });
      return rows[0];
    });
  }

  /** Corre una escritura en el barrio y traduce los choques de unicidad a un 409 con mensaje claro. */
  private async write<T>(communityId: string, conflictMessage: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withCommunity(communityId, fn);
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(conflictMessage);
      if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) throw new BadRequestException('Referencia inválida');
      throw err;
    }
  }
}
