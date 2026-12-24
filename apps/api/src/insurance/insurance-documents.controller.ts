import {
  BadRequestException,
  ConflictException,
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action } from '../authz/permissions';
import { optionalText } from '../common/fields';
import { parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { TODAY, linkIsCurrent } from '../guard/guard-data';
import { ruleSql } from '../platform/access-rules';
import { READ, WRITE } from '../registry/registry.controller';
import { workState } from '../works/work-data';
import { lockOpenWork, requireActiveWorker } from '../works/works.controller';
import { effectivePerson, samePersonAs } from '../registry/person-merge';

/** Tope del archivo ya armado: un PDF escaneado o una foto que el panel achica. La base lo repite. */
export const MAX_DOCUMENT_BYTES = 2_000_000;
const NOT_A_DOCUMENT = 'Subí un PDF o una foto.';
const TOO_HEAVY = 'El archivo pesa más de 2 MB. Escanealo con menos calidad o sacale una foto.';
const DATA_URL = /^data:(application\/pdf|image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;

const invalidFile = (message: string) =>
  new BadRequestException({ message: 'Datos inválidos', errors: [{ field: 'file', message }] });

/**
 * El archivo que manda el panel, como data URL. Se mira el contenido y no solo lo que dice el
 * encabezado: esos bytes después se sirven a otros usuarios con ese tipo.
 */
export function parseDocument(dataUrl: string): { contentType: 'application/pdf' | 'image/jpeg'; bytes: Buffer } {
  const match = DATA_URL.exec(dataUrl);
  if (!match) throw invalidFile(NOT_A_DOCUMENT);
  const contentType = match[1] as 'application/pdf' | 'image/jpeg';
  const bytes = Buffer.from(match[2], 'base64');
  const isPdf = bytes.subarray(0, 5).toString('latin1') === '%PDF-';
  const isJpeg =
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9;
  if (contentType === 'application/pdf' ? !isPdf : !isJpeg) throw invalidFile(NOT_A_DOCUMENT);
  if (bytes.length > MAX_DOCUMENT_BYTES) throw invalidFile(TOO_HEAVY);
  return { contentType, bytes };
}

const documentSchema = z
  .object({
    file: z.string().max(3_000_000),
    fileName: optionalText(200),
    insurer: optionalText(120),
    policyNumber: optionalText(60),
    validUntil: z
      .string({ message: 'Cargá hasta cuándo vale el seguro' })
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD'),
  })
  .strict();

const DOCUMENT_SELECT = `
  select d.id, d.insurer, d.policy_number as "policyNumber", to_char(d.valid_until, 'YYYY-MM-DD') as "validUntil",
         d.file_name as "fileName", d.content_type as "contentType", octet_length(d.content) as size,
         d.uploaded_by_name as "uploadedBy", d.uploaded_at as "uploadedAt",
         case when x.document_id is not null then 'withdrawn'
              when d.valid_until < ${TODAY} then 'expired' else 'valid' end as state,
         case when x.document_id is null then null
              else json_build_object('reason', x.reason, 'byName', x.withdrawn_by_name, 'at', x.withdrawn_at) end
           as withdrawal
    from insurance_documents d
    left join insurance_document_withdrawals x on x.document_id = d.id`;

/** Que el seguro no se haya retirado por error: solo esos cuentan para vencimientos y avisos. */
const NOT_WITHDRAWN = (doc: string) =>
  `not exists (select 1 from insurance_document_withdrawals x where x.document_id = ${doc}.id)`;

const withdrawSchema = z
  .object({ reason: z.string({ message: 'Escribí por qué lo retirás.' }).trim().min(1, 'Escribí por qué lo retirás.').max(300) })
  .strict();
const ORDER = 'order by d.valid_until desc, d.uploaded_at desc, d.id';

type Subject = { workerId: string } | { personId: string };

/**
 * Seguros vencidos o por vencer (con los días de anticipación que eligió el barrio) de quienes todavía pueden entrar: obreros de una obra en curso o
 * por empezar, y personas del padrón con un vínculo vigente con una UF activa. Primero los
 * vencidos, cada grupo por fecha.
 */
export const EXPIRING_WORKERS = `
  select 'worker' as kind, k.id, w.id as "workId", null::uuid as "personId", k.full_name as "fullName",
         json_build_array(json_build_object('id', l.id, 'code', l.code)) as lots, w.description as "workDescription", array[]::text[] as "linkKinds",
         k.insurance_until as until
    from work_workers k
    join works w on w.id = k.work_id
    join lots l on l.id = w.lot_id
   where k.removed_at is null and ${workState('w')} in ('active', 'upcoming')
     and k.insurance_until <= ${TODAY} + ${ruleSql('insuranceNoticeDays', 'l.community_id')}`;
export const EXPIRING_PERSONS = `
  select 'person' as kind, p.id, null::uuid as "workId", p.id as "personId", p.full_name as "fullName",
         json_agg(distinct jsonb_build_object('id', l.id, 'code', l.code)) as lots, null as "workDescription",
         array_agg(distinct k.kind order by k.kind) as "linkKinds", s.until
    from persons p
    join (select ${effectivePerson('d.person_id')} as person_id, max(d.valid_until) as until from insurance_documents d
           where d.person_id is not null and ${NOT_WITHDRAWN('d')} group by 1) s on s.person_id = p.id
    join lot_links k on k.person_id = p.id and ${linkIsCurrent('k')}
    join lots l on l.id = k.lot_id and l.retired_at is null
   where s.until <= ${TODAY} + ${ruleSql('insuranceNoticeDays', 'l.community_id')}
   group by p.id, p.full_name, s.until`;

/**
 * Seguros y ART con su archivo, de un obrero o de una persona del padrón. Los de los obreros los
 * cargan y los ven quienes manejan las obras; los del padrón, quienes lo corrigen, y los ve
 * también la guardia. Nada se edita ni se borra.
 */
@Controller('communities/:communityId')
export class InsuranceDocumentsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /** Seguros vencidos o por vencer, para avisar en el inicio. Cada uno ve lo que maneja. */
  @Get('insurance/expiring')
  async expiring(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    const granted = await this.access.assertAny(user, ['works.manage', WRITE], communityId);
    const parts = [
      ...(granted.has('works.manage') ? [EXPIRING_WORKERS] : []),
      ...(granted.has(WRITE) ? [EXPIRING_PERSONS] : []),
    ];
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query(
        `select e.kind, e.id, e."workId", e."personId", e."fullName", e.lots, e."workDescription", e."linkKinds",
                to_char(e.until, 'YYYY-MM-DD') as "untilDate", e.until < ${TODAY} as expired,
                (e.until - ${TODAY})::int as "daysLeft"
           from (${parts.join(' union all ')}) e
          order by e.until < ${TODAY} desc, e.until, e."fullName", e.id`,
      );
      return rows;
    });
  }

  @Post('works/:workId/workers/:workerId/insurance-documents')
  async uploadForWorker(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Param('workerId', ParseUUIDPipe) workerId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    const input = parseBody(documentSchema, body);
    const file = parseDocument(input.file);
    return this.db.withCommunity(communityId, async (tx) => {
      await lockOpenWork(tx, workId);
      await requireActiveWorker(tx, workId, workerId);
      const id = await this.insert(tx, communityId, user, { workerId }, input, file);
      // Un seguro que vence después del que tenía cargado lo renueva.
      await tx.query('update work_workers set insurance_until = $2 where id = $1 and insurance_until < $2', [
        workerId,
        input.validUntil,
      ]);
      return documentById(tx, id);
    });
  }

  @Get('works/:workId/workers/:workerId/insurance-documents')
  async listForWorker(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('workId', ParseUUIDPipe) workId: string,
    @Param('workerId', ParseUUIDPipe) workerId: string,
  ) {
    await this.access.assert(user, 'works.manage', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query('select 1 from work_workers where id = $1 and work_id = $2', [workerId, workId]);
      if (!found.rows[0]) throw new NotFoundException('Esa persona no figura en la obra.');
      const { rows } = await tx.query(`${DOCUMENT_SELECT} where d.work_worker_id = $1 ${ORDER}`, [workerId]);
      return rows;
    });
  }

  @Post('persons/:personId/insurance-documents')
  async uploadForPerson(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, WRITE, communityId);
    const input = parseBody(documentSchema, body);
    const file = parseDocument(input.file);
    return this.db.withCommunity(communityId, async (tx) => {
      await requirePerson(tx, personId);
      const id = await this.insert(tx, communityId, user, { personId }, input, file);
      return documentById(tx, id);
    });
  }

  @Get('persons/:personId/insurance-documents')
  async listForPerson(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
  ) {
    await this.access.assertAny(user, READ, communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      await requirePerson(tx, personId);
      // La guardia ve los vigentes y los vencidos; los retirados, solo quien carga los seguros.
      const hidden = (await this.access.has(user, WRITE, communityId)) ? '' : 'and x.document_id is null';
      const { rows } = await tx.query(
        `${DOCUMENT_SELECT} where ${samePersonAs('d.person_id', '$1::uuid')} ${hidden} ${ORDER}`,
        [personId],
      );
      return rows;
    });
  }

  /** El archivo tal como se subió. Quién lo puede abrir depende de quién es el seguro. */
  @Get('insurance-documents/:documentId/file')
  @Header('Cache-Control', 'private, no-store')
  async file(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ): Promise<StreamableFile> {
    await this.access.assertAny(user, ['works.manage', ...READ], communityId);
    const doc = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{
        content: Buffer;
        content_type: string;
        file_name: string | null;
        of_worker: boolean;

        withdrawn: boolean;
      }>(
        `select content, content_type, file_name, work_worker_id is not null as of_worker,
                not ${NOT_WITHDRAWN('d')} as withdrawn
           from insurance_documents d where id = $1`,
        [documentId],
      );
      return rows[0];
    });
    if (!doc) throw new NotFoundException('Ese archivo no existe.');
    // Uno retirado lo abre solo quien carga esos seguros (para ver qué se había cargado).
    const allowed: Action[] = doc.of_worker ? ['works.manage'] : doc.withdrawn ? [WRITE] : READ;
    const may = await Promise.all(allowed.map((action) => this.access.has(user, action, communityId)));
    if (doc.withdrawn && !may.some(Boolean)) {
      throw new NotFoundException('Ese archivo no existe.');
    }
    await this.access.assertAny(user, allowed, communityId);
    const fallback = doc.content_type === 'application/pdf' ? 'seguro.pdf' : 'seguro.jpg';
    return new StreamableFile(doc.content, {
      type: doc.content_type,
      disposition: `inline; filename="${attachmentName(doc.file_name, fallback)}"`,
    });
  }

  /**
   * Retira un archivo cargado por error, con motivo. No se borra: figura retirado y deja de contar.
   * Si era el que daba el seguro del obrero, el seguro vuelve al que queda cargado; sin otro, queda
   * vencido desde ayer hasta que se cargue el bueno (la barrera no lo deja pasar con un dato dudoso).
   */
  @Post('insurance-documents/:documentId/withdraw')
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body: unknown,
  ) {
    await this.access.assertAny(user, ['works.manage', WRITE], communityId);
    const { reason } = parseBody(withdrawSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{
        workerId: string | null;
        personId: string | null;
        workId: string | null;
        validUntil: string;
        withdrawn: boolean;
      }>(
        `select d.work_worker_id as "workerId", d.person_id as "personId", k.work_id as "workId",
                to_char(d.valid_until, 'YYYY-MM-DD') as "validUntil", not ${NOT_WITHDRAWN('d')} as withdrawn
           from insurance_documents d left join work_workers k on k.id = d.work_worker_id
          where d.id = $1`,
        [documentId],
      );
      const doc = rows[0];
      if (!doc) throw new NotFoundException('Ese archivo no existe.');
      await this.access.assert(user, doc.workerId ? 'works.manage' : WRITE, communityId);
      if (doc.workerId) await tx.query('select 1 from work_workers where id = $1 for update', [doc.workerId]);
      await tx
        .query(
          `insert into insurance_document_withdrawals (document_id, community_id, reason, withdrawn_by, withdrawn_by_name)
           values ($1, $2, $3, $4, $5)`,
          [documentId, communityId, reason, user.id, user.fullName],
        )
        .catch((err: unknown) => {
          if (pgErrorCode(err) === '23505') throw new ConflictException('Ese archivo ya estaba retirado.');
          throw err;
        });
      if (doc.workerId) {
        // Solo si este archivo era el que daba el seguro: vuelve al mejor de los que quedan.
        await tx.query(
          `update work_workers k
              set insurance_until = coalesce(
                    (select max(d.valid_until) from insurance_documents d
                      where d.work_worker_id = k.id and ${NOT_WITHDRAWN('d')}),
                    ${TODAY} - 1)
            where k.id = $1 and k.insurance_until = $2::date
              and not exists (select 1 from insurance_documents d
                               where d.work_worker_id = k.id and ${NOT_WITHDRAWN('d')} and d.valid_until >= $2::date)`,
          [doc.workerId, doc.validUntil],
        );
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'insurance.withdraw',
        entity: doc.workerId ? 'work_worker' : 'person',
        entityId: (doc.workerId ?? doc.personId)!,
        detail: {
          documentId,
          ...(doc.workerId ? { workerId: doc.workerId } : { personId: doc.personId }),
          validUntil: doc.validUntil,
          reason,
        },
      });
      return documentById(tx, documentId);
    });
  }

  private async insert(
    tx: Tx,
    communityId: string,
    user: AuthUser,
    subject: Subject,
    input: z.infer<typeof documentSchema>,
    file: { contentType: string; bytes: Buffer },
  ): Promise<string> {
    const workerId = 'workerId' in subject ? subject.workerId : null;
    const personId = 'personId' in subject ? subject.personId : null;
    const { rows } = await tx.query<{ id: string }>(
      `insert into insurance_documents (community_id, work_worker_id, person_id, insurer, policy_number, valid_until,
                                        file_name, content_type, content, uploaded_by, uploaded_by_name)
       select $1, $2, $3, $4, $5, $6, $7, $8, $9, u.id, u.full_name from users u where u.id = $10
       returning id`,
      [
        communityId,
        workerId,
        personId,
        input.insurer,
        input.policyNumber,
        input.validUntil,
        input.fileName,
        file.contentType,
        file.bytes,
        user.id,
      ],
    );
    const id = rows[0].id;
    await writeAudit(tx, {
      actorUserId: user.id,
      communityId,
      action: 'insurance.upload',
      entity: workerId ? 'work_worker' : 'person',
      entityId: workerId ?? personId!,
      detail: { documentId: id, ...subject, insurer: input.insurer, validUntil: input.validUntil },
    });
    return id;
  }
}

/** El nombre del archivo va entre comillas: se le sacan las comillas y lo que no sea texto común. */
export function attachmentName(fileName: string | null, fallback: string): string {
  return (fileName ?? fallback).replace(/["\\\r\n]/g, '').replace(/[^\x20-\x7e]/g, '_') || fallback;
}

async function requirePerson(tx: Tx, personId: string): Promise<void> {
  const { rows } = await tx.query('select 1 from persons where id = $1', [personId]);
  if (!rows[0]) throw new NotFoundException('La persona no existe en este barrio');
}

async function documentById(tx: Tx, id: string) {
  const { rows } = await tx.query(`${DOCUMENT_SELECT} where d.id = $1`, [id]);
  return rows[0];
}

/** Hasta cuándo tiene seguro una persona del padrón, según lo cargado. Sin nada cargado, nulo. */
export const PERSON_INSURANCE_UNTIL = (person: string) =>
  `(select to_char(max(d.valid_until), 'YYYY-MM-DD') from insurance_documents d
     where ${samePersonAs('d.person_id', person)} and ${NOT_WITHDRAWN('d')})`;
