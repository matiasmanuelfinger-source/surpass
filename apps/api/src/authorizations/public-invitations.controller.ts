import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { Public } from '../auth/current-user';
import { documentNumber, plate } from '../common/fields';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { AUTHORIZATION_SELECT, AuthorizationRow, LIVE_STATES, communityRules, rulesOf, stateOf } from './authorization-data';
import { CredentialCodes, CredentialRef } from './credential-codes';
import { authorizationExpiry } from './validity';

const guestSchema = z
  .object({ documentNumber: documentNumber.optional(), plate: plate.optional() })
  .strict()
  .refine((v) => v.documentNumber !== undefined || v.plate !== undefined, {
    path: ['documentNumber'],
    message: 'Indicá tu documento o tu patente',
  });

/**
 * Página del invitado: se abre con el enlace que le compartió el residente, sin cuenta.
 *
 * El enlace alcanza para ver la invitación, completar los datos que falten y obtener el QR, y
 * nada más. La respuesta no lleva identificadores internos ni el documento completo.
 */
@Controller('public/invitations')
export class PublicInvitationsController {
  constructor(
    private readonly db: Database,
    private readonly codes: CredentialCodes,
  ) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'private, no-store')
  async view(@Param('token') token: string) {
    const ref = this.refOf(token);
    return this.db.withCommunity(ref.communityId, (tx) => this.load(tx, ref));
  }

  /** El invitado completa su documento (una sola vez) o su patente. */
  @Public()
  @Post(':token/guest')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async fill(@Param('token') token: string, @Body() body: unknown) {
    const ref = this.refOf(token);
    const input = parseBody(guestSchema, body);
    return this.db.withCommunity(ref.communityId, async (tx) => {
      const locked = await tx.query<{ id: string }>(
        `select a.id from authorizations a
          where a.id = (select c.authorization_id from credentials c where c.id = $1) for update`,
        [ref.credentialId],
      );
      if (!locked.rows[0]) throw this.notFound();
      const row = await this.rowOf(tx, ref);
      if (!LIVE_STATES.includes(stateOf(row, await communityRules(tx, ref.communityId)))) {
        throw new ConflictException('Esta invitación ya no está vigente.');
      }
      if (input.documentNumber !== undefined && row.guestDocument !== null) {
        throw new ConflictException(
          'El documento ya está cargado. Si está mal, pedile a quien te invitó una invitación nueva.',
        );
      }
      await tx.query('update authorizations set guest_document = coalesce($2, guest_document), plate = coalesce($3, plate) where id = $1', [
        row.id,
        input.documentNumber ?? null,
        input.plate ?? null,
      ]);
      await writeAudit(tx, {
        // Lo hizo el invitado con su enlace: no hay un usuario del sistema detrás.
        actorUserId: null,
        communityId: ref.communityId,
        action: 'authorization.guest_update',
        entity: 'authorization',
        entityId: row.id,
        detail: { fields: (['documentNumber', 'plate'] as const).filter((field) => input[field] !== undefined) },
      });
      return this.load(tx, ref);
    });
  }

  private notFound() {
    return new NotFoundException('La invitación no existe.');
  }

  private refOf(token: string): CredentialRef {
    const ref = this.codes.readLinkToken(token);
    if (!ref) throw this.notFound();
    return ref;
  }

  private async rowOf(tx: Tx, ref: CredentialRef): Promise<AuthorizationRow> {
    const { rows } = await tx.query<AuthorizationRow>(
      `${AUTHORIZATION_SELECT} where a.id = (select c.authorization_id from credentials c where c.id = $1)`,
      [ref.credentialId],
    );
    if (!rows[0]) throw this.notFound();
    return rows[0];
  }

  private async load(tx: Tx, ref: CredentialRef) {
    const row = await this.rowOf(tx, ref);
    const rules = await communityRules(tx, ref.communityId);
    const community = await tx.query<{ name: string; address: string | null; guard_phone: string | null }>(
      'select name, address, guard_phone from communities where id = $1',
      [ref.communityId],
    );
    const state = stateOf(row, rules);
    // El QR se entrega recién cuando la guardia va a poder comprobar quién lo trae.
    const showQr = row.guestDocument !== null && LIVE_STATES.includes(state);
    return {
      communityName: community.rows[0].name,
      // Para llegar y para llamar a la guardia si algo falla, cuando el barrio los cargó.
      communityAddress: community.rows[0].address,
      guardPhone: community.rows[0].guard_phone,
      lotCode: row.lotCode,
      hostName: row.createdByName,
      kind: row.kind,
      category: row.category,
      guestName: row.guestName,
      hasDocument: row.guestDocument !== null,
      documentHint: row.guestDocument?.slice(-3) ?? null,
      plate: row.plate,
      companions: row.companions,
      validFrom: row.validFrom,
      validUntil: row.validUntil,
      weekdays: row.weekdays,
      timeFrom: row.timeFrom,
      timeUntil: row.timeUntil,
      state,
      qr: showQr
        ? this.codes.qrText({
            credentialId: ref.credentialId,
            communityId: ref.communityId,
            expiresAt: authorizationExpiry(rulesOf(row), rules.marginHours),
          })
        : null,
    };
  }
}
