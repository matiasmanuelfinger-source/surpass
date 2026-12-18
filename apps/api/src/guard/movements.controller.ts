import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { blankAsNull, documentNumber, optionalText, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import {
  INSIDE_SELECT,
  MOVEMENT_SELECT,
  REJECTION_SELECT,
  RESIDENT_KINDS,
  TIME_ZONE,
  TODAY,
  isEffective,
  isLatest,
  isOpenStay,
  linkIsCurrent,
  movementById,
  orderByKind,
  requireLot,
  requireOpenShift,
} from './guard-data';
import { parsePhoto } from './photo';

/** Quién puede ver movimientos: la guardia los de su turno, la administración los de cualquier día. */
const VIEW: Action[] = ['movements.view_shift', 'movements.view_all'];

/** Cuánto dura el efecto de un rechazo sobre nuevos intentos de la misma visita al mismo lote. */
const REJECTION_HOURS = 12;
/** Permanencia máxima de fábrica, en minutos. Un barrio puede cambiarla en su configuración. */
const DEFAULT_STAY_LIMITS: Record<string, number> = { delivery: 60, service: 240 };

const visitorSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  documentNumber: blankAsNull(documentNumber),
});
const companions = z.number().int().min(0).max(50);
const reason = z.string().trim().min(5, 'Escribí el motivo').max(300);

const entrySchema = z
  .object({
    personId: z.string().uuid().optional(),
    visitor: visitorSchema.optional(),
    lotId: z.string().uuid(),
    plate: blankAsNull(plate),
    companions: companions.default(0),
    notes: optionalText(300),
    method: z.enum(['manual', 'dni_scan']).default('manual'),
    category: z.enum(['visit', 'delivery', 'service']).default('visit'),
    approval: z.object({ answeredByPersonId: z.string().uuid() }).optional(),
    override: z.object({ reason }).optional(),
    confirmAlreadyInside: z.boolean().default(false),
    photo: z.string().optional(),
  })
  .refine((v) => (v.personId === undefined) !== (v.visitor === undefined), {
    path: ['visitor'],
    message: 'Indicá una persona del padrón o los datos de la visita',
  });

const exitSchema = z.union([
  z.object({ entryId: z.string().uuid() }).strict(),
  z.object({ personId: z.string().uuid(), lotId: z.string().uuid(), plate: blankAsNull(plate) }).strict(),
]);

const rejectionSchema = z
  .object({
    personId: z.string().uuid().optional(),
    visitor: visitorSchema.optional(),
    lotId: z.string().uuid(),
    answeredByPersonId: z.string().uuid(),
  })
  .refine((v) => (v.personId === undefined) !== (v.visitor === undefined), {
    path: ['visitor'],
    message: 'Indicá una persona del padrón o los datos de la visita',
  });

const correctionSchema = z
  .object({
    reason,
    void: z.boolean().default(false),
    changes: z
      .object({
        fullName: z.string().trim().min(1).max(120),
        documentNumber: blankAsNull(documentNumber),
        plate: blankAsNull(plate),
        companions,
        notes: optionalText(300),
      })
      .partial()
      .strict()
      .optional(),
  })
  .refine((v) => v.void !== (v.changes !== undefined && Object.keys(v.changes).length > 0), {
    path: ['changes'],
    message: 'Indicá qué dato corregir o anulá el movimiento, una de las dos cosas',
  });

/** Máximo de movimientos por consulta. El total real viaja aparte para que el panel avise si hay más. */
const MAX_LISTED = 500;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

interface Identity {
  personId: string | null;
  fullName: string;
  documentNumber: string | null;
}

interface MovementRow {
  id: string;
  origin_id: string;
  direction: 'entry' | 'exit';
  occurred_at: Date;
  shift_id: string;
  guard_post_id: string;
  guard_user_id: string;
  method: string;
  category: string;
  person_id: string | null;
  full_name: string;
  document_number: string | null;
  lot_id: string;
  plate: string | null;
  companions: number;
  notes: string | null;
  basis: string | null;
  consultation_id: string | null;
  override_reason: string | null;
  max_stay_minutes: number | null;
  entry_origin_id: string | null;
  voided: boolean;
}

/** Evita que dos puestos registren a la vez sobre la misma persona o el mismo ingreso. */
const lock = (tx: Tx, key: string) => tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);

@Controller('communities/:communityId')
export class MovementsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  // ---- Ingresos ----

  @Post('movements/entries')
  async registerEntry(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(entrySchema, body);
    const photo = input.photo === undefined ? null : parsePhoto(input.photo);
    const mayOverride = input.override ? await this.access.has(user, 'rejection.override', communityId) : false;

    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const lot = await requireLot(tx, input.lotId);
      const who = await this.identify(tx, input);
      await lock(tx, `${communityId}:${who.personId ?? who.documentNumber ?? who.fullName.toLowerCase()}`);

      // Un vínculo vigente con el lote alcanza para entrar. Sin él, decide el lote.
      const linkKind = who.personId ? await this.currentLinkKind(tx, who.personId, lot.id) : null;
      let category: string;
      let basis: 'registry' | 'consultation' | 'override';
      let consultationId: string | null = null;
      if (linkKind) {
        category = RESIDENT_KINDS.includes(linkKind) ? 'resident' : linkKind;
        basis = 'registry';
      } else {
        category = input.category;
        const rejectionId = await this.activeRejection(tx, lot.id, who);
        if (input.override) {
          if (!mayOverride) throw new ForbiddenException('Solo un supervisor puede pasar por alto un rechazo.');
          if (!rejectionId) {
            throw new BadRequestException('No hay un rechazo vigente para pasar por alto. Consultá al lote.');
          }
          basis = 'override';
          consultationId = rejectionId;
        } else if (rejectionId) {
          throw new ConflictException({
            code: 'rejected',
            message: 'El lote rechazó esta visita. Solo un supervisor puede autorizar el ingreso, con motivo escrito.',
          });
        } else if (input.approval) {
          basis = 'consultation';
          consultationId = await this.recordConsultation(tx, {
            communityId,
            lotId: lot.id,
            who,
            outcome: 'approved',
            answeredByPersonId: input.approval.answeredByPersonId,
            shiftId: shift.id,
            guardUserId: user.id,
          });
        } else {
          throw new ConflictException({
            code: 'needs_approval',
            message: 'No tiene autorización vigente para ese lote. Consultá al lote antes de registrar el ingreso.',
          });
        }
      }

      if (category !== 'resident') {
        const open = await this.openStayOf(tx, who);
        if (open && !input.confirmAlreadyInside) {
          throw new ConflictException({
            code: 'already_inside',
            message: 'Esta persona figura adentro y no registró la salida.',
            inside: { entryId: open.id, since: open.occurred_at, lotCode: open.lot_code },
          });
        }
        if (open) await this.insertExit(tx, communityId, open, shift, user.id, 'regularization');
      }

      const maxStay = category in DEFAULT_STAY_LIMITS ? await this.stayLimit(tx, communityId, category) : null;
      const { rows } = await tx.query<{ id: string }>(
        `with fresh as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                                category, person_id, full_name, document_number, lot_id, plate, companions, notes,
                                basis, consultation_id, override_reason, max_stay_minutes)
         select id, id, $1, 'entry', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17 from fresh
         returning id`,
        [
          communityId,
          shift.id,
          shift.guardPostId,
          user.id,
          input.method,
          category,
          who.personId,
          who.fullName,
          who.documentNumber,
          lot.id,
          input.plate,
          input.companions,
          input.notes,
          basis,
          consultationId,
          basis === 'override' ? input.override?.reason : null,
          maxStay,
        ],
      );
      const id = rows[0].id;
      if (photo) {
        await tx.query('insert into movement_photos (movement_id, community_id, content) values ($1, $2, $3)', [
          id,
          communityId,
          photo,
        ]);
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'movement.entry',
        entity: 'movement',
        entityId: id,
        detail: { lotId: lot.id, category, basis },
      });
      return movementById(tx, id);
    });
  }

  // ---- Rechazos ----

  @Post('rejections')
  async registerRejection(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(rejectionSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      const lot = await requireLot(tx, input.lotId);
      const who = await this.identify(tx, input);
      const id = await this.recordConsultation(tx, {
        communityId,
        lotId: lot.id,
        who,
        outcome: 'rejected',
        answeredByPersonId: input.answeredByPersonId,
        shiftId: shift.id,
        guardUserId: user.id,
      });
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'visit.reject',
        entity: 'consultation',
        entityId: id,
        detail: { lotId: lot.id, answeredByPersonId: input.answeredByPersonId },
      });
      const { rows } = await tx.query(`${REJECTION_SELECT} where q.id = $1`, [id]);
      return rows[0];
    });
  }

  // ---- Egresos ----

  @Post('movements/exits')
  async registerExit(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const input = parseBody(exitSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const shift = await requireOpenShift(tx, user.id);
      let id: string;
      if ('entryId' in input) {
        const entry = await this.latestOfChain(tx, input.entryId);
        if (!entry || entry.direction !== 'entry') throw new NotFoundException('El ingreso no existe en este barrio');
        await lock(tx, `exit:${entry.origin_id}`);
        if (entry.voided) throw new ConflictException('Ese ingreso está anulado.');
        if (await this.hasEffectiveExit(tx, entry.origin_id)) {
          throw new ConflictException('Ese ingreso ya tiene registrada la salida.');
        }
        id = await this.insertExit(tx, communityId, entry, shift, user.id, 'manual');
      } else {
        // Un residente sale sin que haga falta haber registrado su ingreso.
        const lot = await requireLot(tx, input.lotId);
        const who = await this.identify(tx, { personId: input.personId });
        const kind = await this.currentLinkKind(tx, input.personId, lot.id);
        if (!kind || !RESIDENT_KINDS.includes(kind)) {
          throw new BadRequestException('Solo un residente vigente del lote puede salir sin un ingreso registrado.');
        }
        const { rows } = await tx.query<{ id: string }>(
          `with fresh as (select gen_random_uuid() as id)
           insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                                  category, person_id, full_name, document_number, lot_id, plate)
           select id, id, $1, 'exit', $2, $3, $4, 'manual', 'resident', $5, $6, $7, $8, $9 from fresh
           returning id`,
          [communityId, shift.id, shift.guardPostId, user.id, who.personId, who.fullName, who.documentNumber, lot.id, input.plate],
        );
        id = rows[0].id;
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'movement.exit',
        entity: 'movement',
        entityId: id,
      });
      return movementById(tx, id);
    });
  }

  // ---- Consultas ----

  @Get('movements/inside')
  async inside(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, VIEW, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(`${INSIDE_SELECT} order by overdue desc, m.occurred_at, m.id`);
      return rows;
    });
  }

  /**
   * Con fecha: los movimientos de ese día (solo quien ve todo el barrio). Sin fecha: los de hoy
   * para quien ve todo el barrio, y los de su turno para la guardia. Lo más nuevo va primero.
   */
  @Get('movements')
  async list(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Query('date') date?: string,
    @Query('limit') limitText?: string,
  ) {
    const granted = await this.access.assertAny(user, VIEW, communityId);
    const limit = limitText === undefined ? MAX_LISTED : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LISTED) {
      throw new BadRequestException(`El límite va de 1 a ${MAX_LISTED}`);
    }
    const seesAll = granted.has('movements.view_all');
    if (date !== undefined) {
      if (!dateSchema.safeParse(date).success) throw new BadRequestException('Fecha con formato AAAA-MM-DD');
      if (!seesAll) throw new ForbiddenException('Solo podés ver los movimientos de tu turno.');
    }
    return this.db.withCommunity(communityId, async (tx) => {
      let range: { movements: string; rejections: string; params: unknown[] };
      if (seesAll) {
        const day = date === undefined ? TODAY : '$1::date';
        const from = `(${day}::timestamp at time zone '${TIME_ZONE}')`;
        const to = `((${day} + 1)::timestamp at time zone '${TIME_ZONE}')`;
        range = {
          movements: `m.occurred_at >= ${from} and m.occurred_at < ${to}`,
          rejections: `q.created_at >= ${from} and q.created_at < ${to}`,
          params: date === undefined ? [] : [date],
        };
      } else {
        const shift = await requireOpenShift(tx, user.id);
        range = { movements: 'm.occurred_at >= $1', rejections: 'q.created_at >= $1', params: [shift.startedAt] };
      }
      const movements = await tx.query(
        `${MOVEMENT_SELECT} where ${range.movements} and ${isLatest('m')}
          order by m.occurred_at desc, m.created_at desc limit ${limit}`,
        range.params,
      );
      const total = await tx.query<{ n: number }>(
        `select count(*)::int as n from movements m where ${range.movements} and ${isLatest('m')}`,
        range.params,
      );
      const rejections = await tx.query(
        `${REJECTION_SELECT} where q.outcome = 'rejected' and ${range.rejections} order by q.created_at desc limit 200`,
        range.params,
      );
      return { movements: movements.rows, rejections: rejections.rows, total: total.rows[0].n };
    });
  }

  @Get('movements/:movementId/photo')
  @Header('Cache-Control', 'private, no-store')
  async photo(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('movementId', ParseUUIDPipe) movementId: string,
  ): Promise<StreamableFile> {
    await this.access.assertAny(user, VIEW, communityId);
    const content = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer }>(
        `select ph.content from movements m
           join movement_photos ph on ph.movement_id = coalesce(m.entry_origin_id, m.origin_id)
          where m.id = $1`,
        [movementId],
      );
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException('Ese movimiento no tiene foto');
    return new StreamableFile(content, { type: 'image/jpeg' });
  }

  // ---- Correcciones ----

  /** Un movimiento no se toca: la corrección es un registro nuevo que apunta al que reemplaza. */
  @Post('movements/:movementId/corrections')
  async correct(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('movementId', ParseUUIDPipe) movementId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.correct', communityId);
    const input = parseBody(correctionSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<MovementRow & { superseded: boolean }>(
        `select m.*, not ${isLatest('m')} as superseded from movements m where m.id = $1`,
        [movementId],
      );
      const current = found.rows[0];
      if (!current) throw new NotFoundException('El movimiento no existe en este barrio');
      await lock(tx, `exit:${current.direction === 'entry' ? current.origin_id : (current.entry_origin_id ?? current.origin_id)}`);
      if (current.superseded) {
        throw new ConflictException('Ese movimiento ya fue corregido. Corregí la versión vigente.');
      }
      if (current.voided) throw new ConflictException('Ese movimiento está anulado.');
      if (input.void && current.direction === 'entry' && (await this.hasEffectiveExit(tx, current.origin_id))) {
        throw new ConflictException('Ese ingreso ya tiene salida. Anulá primero la salida.');
      }

      const changes = input.changes ?? {};
      const next = {
        full_name: changes.fullName ?? current.full_name,
        document_number: 'documentNumber' in changes ? changes.documentNumber : current.document_number,
        plate: 'plate' in changes ? changes.plate : current.plate,
        companions: changes.companions ?? current.companions,
        notes: 'notes' in changes ? changes.notes : current.notes,
      };
      const same = (Object.keys(next) as (keyof typeof next)[]).every((key) => next[key] === current[key]);
      if (!input.void && same) throw new BadRequestException('La corrección no cambia ningún dato.');

      let inserted;
      try {
        inserted = await tx.query<{ id: string }>(
          `insert into movements (origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                  method, category, person_id, full_name, document_number, lot_id, plate, companions,
                                  notes, basis, consultation_id, override_reason, max_stay_minutes, entry_origin_id,
                                  corrects_movement_id, correction_reason, corrected_by_user_id, voided)
           select origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                  method, category, person_id, $2, $3, lot_id, $4, $5,
                  $6, basis, consultation_id, override_reason, max_stay_minutes, entry_origin_id,
                  id, $7, $8, $9
             from movements where id = $1
           returning id`,
          [
            current.id,
            next.full_name,
            next.document_number,
            next.plate,
            next.companions,
            next.notes,
            input.reason,
            user.id,
            input.void,
          ],
        );
      } catch (err) {
        // Dos supervisores corrigiendo lo mismo a la vez: gana el primero.
        if ((err as { constraint?: string }).constraint === 'movements_one_correction') {
          throw new ConflictException('Ese movimiento ya fue corregido. Corregí la versión vigente.');
        }
        throw err;
      }
      const id = inserted.rows[0].id;
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'movement.correct',
        entity: 'movement',
        entityId: id,
        detail: { correctsMovementId: current.id, voided: input.void },
      });
      return movementById(tx, id);
    });
  }

  // ---- Ayudas ----

  /** Datos de quien entra o es rechazado: del padrón si se indicó una persona, o los que cargó el guardia. */
  private async identify(
    tx: Tx,
    input: { personId?: string; visitor?: { fullName: string; documentNumber: string | null } },
  ): Promise<Identity> {
    if (input.personId === undefined) {
      const visitor = input.visitor as { fullName: string; documentNumber: string | null };
      return { personId: null, fullName: visitor.fullName, documentNumber: visitor.documentNumber };
    }
    const { rows } = await tx.query<{ full_name: string; document_number: string | null }>(
      'select full_name, document_number from persons where id = $1',
      [input.personId],
    );
    if (!rows[0]) throw new NotFoundException('La persona no existe en este barrio');
    return { personId: input.personId, fullName: rows[0].full_name, documentNumber: rows[0].document_number };
  }

  /** Vínculo vigente más fuerte de la persona con el lote, o null si no tiene. */
  private async currentLinkKind(tx: Tx, personId: string, lotId: string): Promise<string | null> {
    const { rows } = await tx.query<{ kind: string }>(
      `select k.kind from lot_links k
        where k.person_id = $1 and k.lot_id = $2 and ${linkIsCurrent('k')}
        order by ${orderByKind('k')} limit 1`,
      [personId, lotId],
    );
    return rows[0]?.kind ?? null;
  }

  /** Rechazo reciente del lote para esta misma visita: por documento, o por nombre si coincide. */
  private async activeRejection(tx: Tx, lotId: string, who: Identity): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>(
      `select q.id from consultations q
        where q.lot_id = $1 and q.outcome = 'rejected'
          and q.created_at > now() - make_interval(hours => $2)
          and (   ($3::text is not null and q.visitor_document = $3)
               or ($4::uuid is not null and q.person_id = $4)
               or search_text(q.visitor_name) = search_text($5))
        order by q.created_at desc limit 1`,
      [lotId, REJECTION_HOURS, who.documentNumber, who.personId, who.fullName],
    );
    return rows[0]?.id ?? null;
  }

  private async recordConsultation(
    tx: Tx,
    c: {
      communityId: string;
      lotId: string;
      who: Identity;
      outcome: 'approved' | 'rejected';
      answeredByPersonId: string;
      shiftId: string;
      guardUserId: string;
    },
  ): Promise<string> {
    const resident = await tx.query<{ full_name: string }>(
      `select p.full_name from lot_links k join persons p on p.id = k.person_id
        where k.lot_id = $1 and k.person_id = $2 and k.kind = any($3::text[]) and ${linkIsCurrent('k')} limit 1`,
      [c.lotId, c.answeredByPersonId, RESIDENT_KINDS],
    );
    if (!resident.rows[0]) throw new BadRequestException('Solo puede autorizar un residente vigente del lote.');
    const { rows } = await tx.query<{ id: string }>(
      `insert into consultations (community_id, lot_id, person_id, visitor_name, visitor_document, outcome,
                                  answered_by_person_id, answered_by_name, shift_id, guard_user_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [
        c.communityId,
        c.lotId,
        c.who.personId,
        c.who.fullName,
        c.who.documentNumber,
        c.outcome,
        c.answeredByPersonId,
        resident.rows[0].full_name,
        c.shiftId,
        c.guardUserId,
      ],
    );
    return rows[0].id;
  }

  /** Ingreso vigente y sin salida de esta persona, si lo hay. Sin documento ni ficha no se puede saber. */
  private async openStayOf(tx: Tx, who: Identity): Promise<(MovementRow & { lot_code: string }) | null> {
    if (who.personId === null && who.documentNumber === null) return null;
    const { rows } = await tx.query<MovementRow & { lot_code: string }>(
      `select m.*, l.code as lot_code from movements m join lots l on l.id = m.lot_id
        where ${isOpenStay('m')}
          and (($1::uuid is not null and m.person_id = $1) or ($2::text is not null and m.document_number = $2))
        order by m.occurred_at desc limit 1`,
      [who.personId, who.documentNumber],
    );
    return rows[0] ?? null;
  }

  /** Última versión de la cadena de correcciones a la que pertenece el movimiento. */
  private async latestOfChain(tx: Tx, movementId: string): Promise<MovementRow | null> {
    const { rows } = await tx.query<MovementRow>(
      `select m.* from movements m
        where m.origin_id = (select o.origin_id from movements o where o.id = $1) and ${isLatest('m')}`,
      [movementId],
    );
    return rows[0] ?? null;
  }

  private async hasEffectiveExit(tx: Tx, entryOriginId: string): Promise<boolean> {
    const { rows } = await tx.query(
      `select 1 from movements x where x.entry_origin_id = $1 and x.direction = 'exit' and ${isEffective('x')} limit 1`,
      [entryOriginId],
    );
    return rows.length > 0;
  }

  /** Registra la salida que cierra un ingreso, con los datos vigentes de ese ingreso. */
  private async insertExit(
    tx: Tx,
    communityId: string,
    entry: MovementRow,
    shift: { id: string; guardPostId: string },
    userId: string,
    method: 'manual' | 'regularization',
  ): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      `with fresh as (select gen_random_uuid() as id)
       insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                              category, person_id, full_name, document_number, lot_id, plate, companions,
                              entry_origin_id, notes)
       select id, id, $1, 'exit', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14 from fresh
       returning id`,
      [
        communityId,
        shift.id,
        shift.guardPostId,
        userId,
        method,
        entry.category,
        entry.person_id,
        entry.full_name,
        entry.document_number,
        entry.lot_id,
        entry.plate,
        entry.companions,
        entry.origin_id,
        method === 'regularization' ? 'Salida no registrada: se cerró al registrar un nuevo ingreso.' : null,
      ],
    );
    return rows[0].id;
  }

  private async stayLimit(tx: Tx, communityId: string, category: string): Promise<number> {
    const { rows } = await tx.query<{ minutes: string | null }>(
      "select settings -> 'stayLimits' ->> $2 as minutes from communities where id = $1",
      [communityId, category],
    );
    const configured = Number(rows[0]?.minutes);
    return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_STAY_LIMITS[category];
  }
}
