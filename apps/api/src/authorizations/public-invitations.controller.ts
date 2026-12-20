import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { Public } from '../auth/current-user';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';
import { normalizeDocumentNumber, normalizePlate } from '../registry/normalize';
import {
  AUTHORIZATION_SELECT,
  AuthorizationRow,
  GuestField,
  LIVE_STATES,
  communityRules,
  isFullName,
  missingGuestFields,
  rulesOf,
  stateOf,
} from './authorization-data';
import { CredentialCodes, CredentialRef } from './credential-codes';
import { PublicLinkUse, countPublicLinkUse } from './public-link-limit';
import { authorizationExpiry } from './validity';

// La forma del pedido la mira zod; lo que escribió el invitado se revisa abajo, con mensajes que
// le hablan a él y no nombran campos.
const guestSchema = z
  .object({
    fullName: z.string().max(120),
    documentNumber: z.string().max(30),
    birthDate: z.string().max(20),
    phone: z.string().max(40),
    arrival: z.enum(['foot', 'vehicle']),
    plate: z.string().max(20),
    vehicle: z.string().max(80),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { path: ['documentNumber'], message: 'Completá tus datos' });

type GuestInput = z.infer<typeof guestSchema>;

/** Cómo se nombra cada dato que falta, hablándole al invitado. */
const MISSING_LABEL: Record<GuestField, string> = {
  fullName: 'tu nombre y apellido',
  documentNumber: 'tu documento',
  birthDate: 'tu fecha de nacimiento',
  phone: 'tu teléfono',
  arrival: 'cómo llegás (a pie o en vehículo)',
  plate: 'la patente',
  vehicle: 'la marca, modelo y color del vehículo',
};

const FIELD_ORDER: readonly GuestField[] = ['fullName', 'documentNumber', 'birthDate', 'phone', 'arrival', 'plate', 'vehicle'];

const DETAILS_LOCKED = 'Tus datos ya están cargados. Si algo está mal, pedile a quien te invitó una invitación nueva.';

/** Hoy en Argentina, como AAAA-MM-DD. */
const todayInArgentina = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

/** Lo que escribió el invitado, limpio, o un mensaje que le dice qué revisar. */
function cleanGuestInput(input: GuestInput) {
  const bad = (message: string) => new BadRequestException(message);
  const fullName = input.fullName?.trim().replace(/\s+/g, ' ');
  if (fullName !== undefined && !isFullName(fullName)) throw bad('Escribí tu nombre y apellido.');
  const documentNumber = input.documentNumber === undefined ? undefined : normalizeDocumentNumber(input.documentNumber);
  if (documentNumber !== undefined && !/^[0-9A-Z]{5,15}$/.test(documentNumber)) {
    throw bad('Revisá el número de documento: va sin puntos, como figura en tu DNI.');
  }
  const birthDate = input.birthDate?.trim();
  if (birthDate !== undefined) {
    const date = new Date(`${birthDate}T12:00:00Z`);
    const real = /^\d{4}-\d{2}-\d{2}$/.test(birthDate) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(birthDate);
    if (!real || birthDate < '1900-01-01' || birthDate > todayInArgentina()) throw bad('Revisá la fecha de nacimiento.');
  }
  const phone = input.phone?.trim().replace(/\s+/g, ' ');
  if (phone !== undefined && (!/^\+?[0-9 ()-]{6,30}$/.test(phone) || phone.replace(/\D/g, '').length < 8)) {
    throw bad('Revisá el teléfono: con la característica, al menos 8 números.');
  }
  const plate = input.plate === undefined ? undefined : normalizePlate(input.plate);
  if (plate !== undefined && !/^[A-Z0-9]{5,8}$/.test(plate)) throw bad('Revisá la patente.');
  const vehicle = input.vehicle?.trim().replace(/\s+/g, ' ');
  if (vehicle === '') throw bad('Escribí la marca, modelo y color del vehículo.');
  return { fullName, documentNumber, birthDate, phone, arrival: input.arrival, plate, vehicle };
}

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
  async view(@Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    const ref = await this.counted(token, 'view', res);
    return this.db.withCommunity(ref.communityId, (tx) => this.load(tx, ref));
  }

  /** El invitado completa sus datos (una sola vez) y después puede cambiar cómo llega. */
  @Public()
  @Post(':token/guest')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async fill(@Param('token') token: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const ref = await this.counted(token, 'save', res);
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
      // Con los datos completos el código ya se entregó: lo único que cambia es cómo llega.
      const complete = missingGuestFields(row).length === 0;
      if (complete && (input.fullName !== undefined || input.birthDate !== undefined || input.phone !== undefined)) {
        throw new ConflictException(DETAILS_LOCKED);
      }
      const typed = cleanGuestInput(input);
      const arrival = typed.arrival ?? (typed.plate !== undefined || typed.vehicle !== undefined ? 'vehicle' : row.arrival);
      const next = {
        guestName: typed.fullName ?? row.guestName,
        guestDocument: typed.documentNumber ?? row.guestDocument,
        guestBirthDate: typed.birthDate ?? row.guestBirthDate,
        guestPhone: typed.phone ?? row.guestPhone,
        arrival,
        plate: arrival === 'foot' ? null : (typed.plate ?? row.plate),
        vehicle: arrival === 'foot' ? null : (typed.vehicle ?? row.vehicle),
      };
      const missing = missingGuestFields(next);
      if (missing.length > 0) {
        const names = missing.map((field) => MISSING_LABEL[field]);
        const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
        throw new BadRequestException(`Para recibir el código falta ${list}.`);
      }
      await tx.query(
        `update authorizations
            set guest_name = $2, guest_document = $3, guest_birth_date = $4, guest_phone = $5,
                guest_arrival = $6, plate = $7, vehicle = $8
          where id = $1`,
        [row.id, next.guestName, next.guestDocument, next.guestBirthDate, next.guestPhone, next.arrival, next.plate, next.vehicle],
      );
      await writeAudit(tx, {
        // Lo hizo el invitado con su enlace: no hay un usuario del sistema detrás.
        actorUserId: null,
        communityId: ref.communityId,
        action: 'authorization.guest_update',
        entity: 'authorization',
        entityId: row.id,
        // Qué datos mandó, sin los datos: el documento, el teléfono y la fecha quedan solo en la invitación.
        detail: { fields: FIELD_ORDER.filter((field) => input[field] !== undefined) },
      });
      return this.load(tx, ref);
    });
  }

  private notFound() {
    return new NotFoundException('La invitación no existe.');
  }

  /**
   * El enlace verificado, con el pedido sumado a su cuenta. La firma se mira primero: un enlace
   * falso no toca la base.
   */
  private async counted(token: string, use: PublicLinkUse, res: Response): Promise<CredentialRef> {
    const ref = this.refOf(token);
    try {
      await countPublicLinkUse(this.db, ref.credentialId, use);
    } catch (error) {
      res.setHeader('Retry-After', '60');
      throw error;
    }
    return ref;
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
    // Con todos los datos que la guardia necesita, así no los tiene que pedir en la entrada.
    const missing = missingGuestFields(row);
    const showQr = missing.length === 0 && LIVE_STATES.includes(state);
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
      // Qué le falta completar. La fecha de nacimiento y el teléfono no vuelven: la página es pública.
      missing,
      arrival: row.arrival,
      plate: row.plate,
      vehicle: row.vehicle,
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
