import { requireInsuranceOf } from '../platform/access-rules';
import { PERSON_INSURANCE_UNTIL } from '../insurance/insurance-documents.controller';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import {
  AUTHORIZATION_SELECT,
  AuthorizationRow,
  communityRules,
  stateOf,
  toGuardView,
} from '../authorizations/authorization-data';
import { CredentialCodes } from '../authorizations/credential-codes';
import { parseBody } from '../common/http';
import { portalRecipients } from '../consultations/consultation-data';
import { Database, Tx } from '../db/database';
import { normalizeDocumentNumber, normalizePlate } from '../registry/normalize';
import { GUARD_EVENT_WINDOW, GUARD_GUEST_SELECT } from '../events/event-data';
import { GUARD_WORKER_SELECT } from '../works/work-data';
import { parseDniScan } from './dni-scan';
import { GUARD_BLOCK_COLUMNS, blockIsActive } from './block-list';
import { RESIDENT_KINDS, RIDES_WITH_PLATE, TODAY, isOpenStay, linkIsCurrent, orderByKind, requireLot } from './guard-data';
import { effectivePerson } from '../registry/person-merge';
import { PERSON_BEHAVIOR, PERSON_PAPERS } from '../registry/third-party';

/** Una lectura de DNI del formato anterior ronda los 200 caracteres, y un QR de SurPass, 163. */
const lookupSchema = z.object({ query: z.string().trim().min(1).max(500) });

/** Desde cuántos caracteres se busca por comienzo de documento o de patente. */
const MIN_DOCUMENT_PREFIX = 4;
const MIN_PLATE_PREFIX = 3;

const INSIDE_COLUMNS = `
  select m.id as "entryId", m.full_name as "fullName", m.document_number as "documentNumber", m.plate,
         m.category, l.code as "lotCode", m.occurred_at as since, ${RIDES_WITH_PLATE}
    from movements m join lots l on l.id = m.lot_id`;

/**
 * Búsqueda del puesto de guardia: un solo texto que puede ser la lectura de un QR o de un DNI,
 * un nombre, un documento, una patente o una UF. Va por POST para que lo leído del DNI no quede en la
 * dirección del pedido.
 */
@Controller('communities/:communityId/guard')
export class LookupController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly codes: CredentialCodes,
  ) {}

  /** Puestos que el guardia puede tomar, con quién está de turno en cada uno. */
  @Get('posts')
  async posts(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    // También los pide el rondín, para tomar turno.
    await this.access.assertAny(user, ['movements.register', 'patrols.walk'], communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `select p.id, p.name, g.name as "gateName",
                coalesce(
                  (select json_agg(u.full_name order by s.started_at)
                     from shifts s join users u on u.id = s.user_id
                    where s.guard_post_id = p.id and s.ended_at is null),
                  '[]'::json) as "onDuty"
           from guard_posts p join gates g on g.id = p.gate_id
          where p.retired_at is null
          order by g.name, p.name`,
      );
      return rows;
    });
  }

  @Post('lookup')
  @HttpCode(200)
  async lookup(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    const { query } = parseBody(lookupSchema, body);
    if (CredentialCodes.looksLikeQr(query)) {
      return this.db.withCommunity(communityId, (tx) => this.lookupQr(tx, communityId, query));
    }
    const scan = parseDniScan(query);

    // Con una lectura de DNI solo vale el documento exacto. Con texto libre se prueba todo.
    const asDocument = normalizeDocumentNumber(query);
    const asPlate = normalizePlate(query);
    const name = scan ? '' : query;
    const documentPrefix = scan
      ? ''
      : /^[0-9A-Z]+$/.test(asDocument) && /[0-9]/.test(asDocument) && asDocument.length >= MIN_DOCUMENT_PREFIX
        ? asDocument
        : '';
    const exactDocument = scan ? scan.documentNumber : '';
    const platePrefix = !scan && /^[A-Z0-9]+$/.test(asPlate) && asPlate.length >= MIN_PLATE_PREFIX ? asPlate : '';

    return this.db.withCommunity(communityId, async (tx) => {
      const vehicles = await tx.query<{ personId: string | null }>(
        `select v.plate, v.brand, v.model, v.color, v.lot_id as "lotId", l.code as "lotCode", v.person_id as "personId"
           from vehicles v left join lots l on l.id = v.lot_id
          where $1 <> '' and v.plate like $1 || '%'
          order by v.plate limit 10`,
        [platePrefix],
      );
      const vehicleOwners = vehicles.rows.map((v) => v.personId).filter((id) => id !== null);

      const persons = await tx.query(
        `select p.id as "personId", p.full_name as "fullName", p.document_number as "documentNumber",
                to_char(p.curfew_time, 'HH24:MI') as "curfewTime",
                ${PERSON_INSURANCE_UNTIL('p.id')} as "insuranceUntil",
                p.trade, p.company,
                ${PERSON_PAPERS('p.id')} as papers,
                ${PERSON_BEHAVIOR('p.id')} as behavior,
                coalesce(
                  (select json_agg(json_build_object('lotId', l.id, 'lotCode', l.code, 'kind', k.kind,
                                                     'current', ${linkIsCurrent('k')},
                                                     'resident', ${linkIsCurrent('k')} and k.kind = any($5::text[]))
                                   order by l.code, ${orderByKind('k')})
                     from lot_links k join lots l on l.id = k.lot_id
                    where k.person_id = p.id),
                  '[]'::json) as links,
                (select json_build_object('entryId', m.id, 'since', m.occurred_at, 'lotCode', l.code)
                   from movements m join lots l on l.id = m.lot_id
                  where m.person_id = p.id and ${isOpenStay('m')}
                  order by m.occurred_at desc limit 1) as inside
           from persons p
          where p.merged_into is null
            and (($1 <> '' and position(search_text($1) in search_text(p.full_name)) > 0)
             or ($2 <> '' and p.document_number like $2 || '%')
             or ($3 <> '' and p.document_number = $3)
             or p.id = any($4::uuid[]))
          order by lower(p.full_name), p.id limit 20`,
        [name, documentPrefix, exactDocument, vehicleOwners, RESIDENT_KINDS],
      );

      const lots = await tx.query(
        `select id as "lotId", code, block from lots
          where retired_at is null and $1 <> '' and search_text(code) like search_text($1) || '%'
          order by (search_text(code) = search_text($1)) desc, code limit 10`,
        [name],
      );

      const inside = await tx.query(
        `${INSIDE_COLUMNS}
          where ${isOpenStay('m')}
            and (   ($1 <> '' and position(search_text($1) in search_text(m.full_name)) > 0)
                 or ($2 <> '' and m.document_number like $2 || '%')
                 or ($3 <> '' and m.document_number = $3)
                 or ($4 <> '' and m.plate like $4 || '%')
                 or ($4 <> '' and exists (select 1 from movements d where d.id = m.rides_with and d.plate like $4 || '%')))
          order by m.occurred_at, m.rides_with is not null, m.id limit 20`,
        [name, documentPrefix, exactDocument, platePrefix],
      );

      // Autorizaciones que pueden servir hoy para quien se busca. Con la lectura de un DNI entran
      // también las que no declaran documento y llevan un nombre que coincide con el del DNI.
      const candidates = await tx.query<AuthorizationRow>(
        `${AUTHORIZATION_SELECT}
          where a.revoked_at is null
            and a.valid_from <= ${TODAY} + 1 and (a.valid_until is null or a.valid_until >= ${TODAY} - 1)
            and (   ($1 <> '' and position(search_text($1) in search_text(a.guest_name)) > 0)
                 or ($1 <> '' and search_text(l.code) = search_text($1))
                 or ($2 <> '' and a.guest_document like $2 || '%')
                 or ($3 <> '' and a.guest_document = $3)
                 or ($4 <> '' and a.plate like $4 || '%')
                 or ($5 <> '' and a.guest_document is null
                     and string_to_array(search_text(a.guest_name), ' ') <@ string_to_array(search_text($5), ' ')))
          order by a.valid_from desc, a.created_at desc limit 60`,
        [name, documentPrefix, exactDocument, platePrefix, scan?.fullName ?? ''],
      );
      const rules = await communityRules(tx, communityId);
      const authorizations = candidates.rows
        .map((row) => toGuardView(row, stateOf(row, rules)))
        .filter((a) => a.state === 'valid' || a.state === 'out_of_schedule')
        .slice(0, 20);

      // Bloqueos vigentes que coinciden con lo buscado, para que el puesto los vea antes de registrar.
      const blocks = await tx.query(
        `select ${GUARD_BLOCK_COLUMNS} from block_list_entries b
          where ${blockIsActive('b')}
            and (($1 <> '' and position(search_text($1) in search_text(b.full_name)) > 0)
              or ($2 <> '' and b.document_number like $2 || '%')
              or ($3 <> '' and b.document_number = $3)
              or ($4 <> '' and b.plate like $4 || '%')
              or ${effectivePerson('b.person_id')} = any($5::uuid[]))
          order by b.created_at desc limit 10`,
        [name, documentPrefix, exactDocument, platePrefix, persons.rows.map((p) => p.personId as string)],
      );
      // Personal de obras que coincide: el puesto ve si hoy puede entrar y, si no, por qué.
      const workers = await tx.query(
        `${GUARD_WORKER_SELECT}
          where k.removed_at is null and w.closed_at is null
            and (($1 <> '' and position(search_text($1) in search_text(k.full_name)) > 0)
              or ($2 <> '' and k.document_number like $2 || '%')
              or ($3 <> '' and k.document_number = $3))
          order by lower(k.full_name), k.id limit 20`,
        [name, documentPrefix, exactDocument],
      );
      // Invitados de los eventos del día. Con la lectura de un DNI entran también los que están en la
      // lista sin documento y llevan un nombre que coincide con el del DNI.
      const eventGuests = await tx.query(
        `${GUARD_GUEST_SELECT}
          where g.removed_at is null and ${GUARD_EVENT_WINDOW('e')}
            and (($1 <> '' and position(search_text($1) in search_text(g.full_name)) > 0)
              or ($2 <> '' and g.document_number like $2 || '%')
              or ($3 <> '' and g.document_number = $3)
              or ($4 <> '' and g.document_number is null
                  and string_to_array(search_text(g.full_name), ' ') <@ string_to_array(search_text($4), ' ')))
          order by lower(g.full_name), g.id limit 20`,
        [name, documentPrefix, exactDocument, scan?.fullName ?? ''],
      );
      const community = await tx.query<{ settings: unknown }>('select settings from communities where id = $1', [
        communityId,
      ]);
      return {
        scan,
        qr: null,
        insuranceRequired: requireInsuranceOf(community.rows[0]?.settings),
        blocks: blocks.rows,
        workers: workers.rows,
        eventGuests: eventGuests.rows,
        persons: persons.rows,
        vehicles: vehicles.rows,
        lots: lots.rows,
        inside: inside.rows,
        authorizations,
      };
    });
  }

  /**
   * Lectura de un QR de SurPass. Primero se verifica la firma; después, el estado de la
   * autorización en la base, que es lo que manda: un código auténtico puede estar anulado o usado.
   */
  private async lookupQr(tx: Tx, communityId: string, text: string) {
    const empty = {
      scan: null,
      blocks: [],
      workers: [],
      eventGuests: [],
      persons: [],
      vehicles: [],
      lots: [],
      inside: [],
      authorizations: [],
    };
    const payload = this.codes.readQr(text);
    if (!payload) return { ...empty, qr: 'invalid' };
    if (payload.communityId !== communityId) return { ...empty, qr: 'other_community' };
    const found = await tx.query<AuthorizationRow>(
      `${AUTHORIZATION_SELECT} where a.id = (select c.authorization_id from credentials c where c.id = $1)`,
      [payload.credentialId],
    );
    const row = found.rows[0];
    if (!row) return { ...empty, qr: 'invalid' };
    const inside = await tx.query(
      `${INSIDE_COLUMNS} where m.authorization_id = $1 and ${isOpenStay('m')} order by m.occurred_at`,
      [row.id],
    );
    const blocks = await tx.query(
      `select ${GUARD_BLOCK_COLUMNS} from block_list_entries b
        where ${blockIsActive('b')}
          and ((b.document_number is not null and b.document_number = $1) or (b.plate is not null and b.plate = $2))`,
      [row.guestDocument, row.plate],
    );
    return {
      ...empty,
      qr: 'ok',
      blocks: blocks.rows,
      inside: inside.rows,
      authorizations: [toGuardView(row, stateOf(row, await communityRules(tx, communityId)))],
    };
  }

  /** Ficha de la UF para el guardia: a quién llamar y quién puede autorizar una visita. */
  @Get('lots/:lotId')
  async lot(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('lotId', ParseUUIDPipe) lotId: string,
  ) {
    await this.access.assert(user, 'movements.register', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const lot = await requireLot(tx, lotId);
      const residents = await tx.query(
        `select p.id as "personId", p.full_name as "fullName", k.kind, p.phone,
                k.kind = any($2::text[]) as "canApprove"
           from lot_links k join persons p on p.id = k.person_id
          where k.lot_id = $1 and ${linkIsCurrent('k')}
          order by ${orderByKind('k')}, lower(p.full_name), k.id`,
        [lotId, RESIDENT_KINDS],
      );
      return {
        lotId: lot.id,
        code: lot.code,
        block: lot.block,
        residents: residents.rows,
        // A quiénes les llega la consulta si el guardia la manda por el portal.
        portalRecipients: await portalRecipients(tx, communityId, lotId),
      };
    });
  }
}
