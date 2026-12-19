import { BadRequestException, Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { SheetRow, parseRegistrySheet } from './registry-sheet';

const importSchema = z.object({
  csv: z.string().min(1).max(2_000_000),
  dryRun: z.boolean().default(false),
});

interface Tally {
  created: number;
  existing: number;
}

export interface ImportSummary {
  lots: Tally;
  persons: Tally;
  links: Tally;
  vehicles: Tally;
}

interface ImportWarning {
  row: number;
  message: string;
}

/** Corta la transacción del modo de prueba llevándose el resultado: así no queda nada escrito. */
class DryRunRollback extends Error {
  constructor(readonly outcome: { summary: ImportSummary; warnings: ImportWarning[] }) {
    super('dry run');
  }
}

/** Compara nombres sin distinguir mayúsculas, acentos ni espacios de más. */
const nameKey = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Lleva la cuenta de lo creado y lo que ya existía, contando cada cosa una sola vez. */
class Counter {
  private readonly created = new Set<string>();
  private readonly existing = new Set<string>();
  markCreated(key: string) {
    this.created.add(key);
  }
  markExisting(key: string) {
    if (!this.created.has(key)) this.existing.add(key);
  }
  tally(): Tally {
    return { created: this.created.size, existing: this.existing.size };
  }
}

@Controller('communities/:communityId/registry')
export class RegistryImportController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  /**
   * Carga el padrón desde una planilla CSV. Es todo o nada: si una fila tiene un error no se
   * importa ninguna. Lo que ya existe (UF por código, persona por documento, patente) no se
   * modifica, así que repetir la misma planilla no duplica datos. Con `dryRun` hace el recorrido
   * completo y lo deshace, para mostrar el resultado antes de confirmar.
   */
  @Post('import')
  @HttpCode(200)
  async import(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'registry.manage', communityId);
    const input = parseBody(importSchema, body);
    const sheet = parseRegistrySheet(input.csv);
    if (sheet.errors.length > 0) {
      throw new BadRequestException({
        message: 'La planilla tiene errores y no se importó nada',
        errors: sheet.errors,
      });
    }

    let outcome: { summary: ImportSummary; warnings: ImportWarning[] };
    try {
      outcome = await this.db.withCommunity(communityId, async (tx) => {
        await refuseRetiredLots(tx, sheet.rows);
        const result = await importRows(tx, communityId, sheet.rows);
        if (input.dryRun) throw new DryRunRollback(result);
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'registry.import',
          entity: 'community',
          entityId: communityId,
          detail: { ...result.summary },
        });
        return result;
      });
    } catch (err) {
      if (!(err instanceof DryRunRollback)) throw err;
      outcome = err.outcome;
    }
    return {
      dryRun: input.dryRun,
      ...outcome.summary,
      warnings: outcome.warnings,
      ignoredColumns: sheet.ignoredColumns,
    };
  }
}

/** Una UF dada de baja no recibe gente por planilla: hay que reactivarla antes. */
async function refuseRetiredLots(tx: Tx, rows: SheetRow[]): Promise<void> {
  const { rows: retired } = await tx.query<{ code: string }>(
    'select code from lots where retired_at is not null and code = any($1::text[])',
    [[...new Set(rows.map((r) => r.lotCode))]],
  );
  if (retired.length === 0) return;
  const codes = new Set(retired.map((r) => r.code));
  throw new BadRequestException({
    message: 'La planilla tiene errores y no se importó nada',
    errors: rows
      .filter((r) => codes.has(r.lotCode))
      .map((r) => ({ row: r.row, field: 'lote', message: `La UF ${r.lotCode} está dada de baja: reactivala antes de cargarle gente` })),
  });
}

async function importRows(
  tx: Tx,
  communityId: string,
  rows: SheetRow[],
): Promise<{ summary: ImportSummary; warnings: ImportWarning[] }> {
  const warnings: ImportWarning[] = [];
  const counters = { lots: new Counter(), persons: new Counter(), links: new Counter(), vehicles: new Counter() };

  // Estado actual del barrio, leído una sola vez. La política por fila ya lo limita a este barrio.
  const lots = new Map<string, string>();
  for (const r of (await tx.query<{ id: string; code: string }>('select id, code from lots')).rows) {
    lots.set(r.code, r.id);
  }
  const lotCodeById = new Map([...lots].map(([code, id]) => [id, code]));

  const personsByDocument = new Map<string, { id: string; fullName: string }>();
  for (const r of (
    await tx.query<{ id: string; document_number: string; full_name: string }>(
      'select id, document_number, full_name from persons where document_number is not null',
    )
  ).rows) {
    personsByDocument.set(r.document_number, { id: r.id, fullName: r.full_name });
  }

  // Personas sin documento: solo se pueden reconocer por nombre dentro de la misma UF.
  const undocumentedByLot = new Map<string, string>();
  for (const r of (
    await tx.query<{ lot_id: string; id: string; full_name: string }>(
      `select k.lot_id, p.id, p.full_name from lot_links k join persons p on p.id = k.person_id
        where p.document_number is null`,
    )
  ).rows) {
    undocumentedByLot.set(`${r.lot_id}|${nameKey(r.full_name)}`, r.id);
  }

  const links = new Set<string>();
  for (const r of (await tx.query<{ lot_id: string; person_id: string; kind: string }>('select lot_id, person_id, kind from lot_links')).rows) {
    links.add(`${r.lot_id}|${r.person_id}|${r.kind}`);
  }

  const vehicleLot = new Map<string, string | null>();
  for (const r of (await tx.query<{ plate: string; lot_id: string | null }>('select plate, lot_id from vehicles')).rows) {
    vehicleLot.set(r.plate, r.lot_id);
  }

  for (const row of rows) {
    let lotId = lots.get(row.lotCode);
    if (lotId) {
      counters.lots.markExisting(row.lotCode);
    } else {
      const inserted = await tx.query<{ id: string }>(
        'insert into lots (community_id, code, block) values ($1, $2, $3) returning id',
        [communityId, row.lotCode, row.block],
      );
      lotId = inserted.rows[0].id;
      lots.set(row.lotCode, lotId);
      lotCodeById.set(lotId, row.lotCode);
      counters.lots.markCreated(row.lotCode);
    }

    let personId: string | null = null;
    if (row.fullName !== null) {
      const undocumentedKey = `${lotId}|${nameKey(row.fullName)}`;
      const known = row.documentNumber !== null ? personsByDocument.get(row.documentNumber) : undefined;
      if (known) {
        personId = known.id;
        counters.persons.markExisting(personId);
        if (nameKey(known.fullName) !== nameKey(row.fullName)) {
          warnings.push({
            row: row.row,
            message: `El documento ${row.documentNumber} ya figura como «${known.fullName}»; se conservó ese nombre`,
          });
        }
      } else if (row.documentNumber === null && undocumentedByLot.has(undocumentedKey)) {
        personId = undocumentedByLot.get(undocumentedKey)!;
        counters.persons.markExisting(personId);
      } else {
        const inserted = await tx.query<{ id: string }>(
          `insert into persons (community_id, full_name, document_number, phone, email)
           values ($1, $2, $3, $4, $5) returning id`,
          [communityId, row.fullName, row.documentNumber, row.phone, row.email],
        );
        personId = inserted.rows[0].id;
        counters.persons.markCreated(personId);
        if (row.documentNumber !== null) {
          personsByDocument.set(row.documentNumber, { id: personId, fullName: row.fullName });
        } else {
          undocumentedByLot.set(undocumentedKey, personId);
        }
      }

      const linkKey = `${lotId}|${personId}|${row.kind}`;
      if (links.has(linkKey)) {
        counters.links.markExisting(linkKey);
      } else {
        await tx.query(
          `insert into lot_links (community_id, lot_id, person_id, kind, valid_from, valid_until)
           values ($1, $2, $3, $4, $5, $6)`,
          [communityId, lotId, personId, row.kind, row.validFrom, row.validUntil],
        );
        links.add(linkKey);
        counters.links.markCreated(linkKey);
      }
    }

    if (row.plate !== null) {
      if (vehicleLot.has(row.plate)) {
        counters.vehicles.markExisting(row.plate);
        const currentLotId = vehicleLot.get(row.plate) ?? null;
        if (currentLotId !== lotId) {
          const where = currentLotId ? ` en la UF ${lotCodeById.get(currentLotId)}` : '';
          warnings.push({
            row: row.row,
            message: `La patente ${row.plate} ya está registrada${where}; no se modificó`,
          });
        }
      } else {
        await tx.query('insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4)', [
          communityId,
          lotId,
          personId,
          row.plate,
        ]);
        vehicleLot.set(row.plate, lotId);
        counters.vehicles.markCreated(row.plate);
      }
    }
  }

  return {
    summary: {
      lots: counters.lots.tally(),
      persons: counters.persons.tally(),
      links: counters.links.tally(),
      vehicles: counters.vehicles.tally(),
    },
    warnings,
  };
}
