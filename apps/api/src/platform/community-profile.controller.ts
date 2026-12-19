import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database, Tx } from '../db/database';

/** Texto opcional: vacío o solo espacios se guarda como nada. */
const optional = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => (v?.trim() ? v.trim() : null));

const profileSchema = z
  .object({
    name: z.string().trim().min(1, 'Escribí el nombre del barrio.').max(120),
    kind: z.enum(['barrio', 'country', 'club']),
    address: optional(200),
    guardPhone: optional(30),
  })
  .strict();
type Profile = z.infer<typeof profileSchema>;

const KEYS = ['name', 'kind', 'address', 'guardPhone'] as const;

async function profileOf(tx: Tx, communityId: string, lock = false): Promise<Profile> {
  const { rows } = await tx.query<Profile>(
    `select name, kind, address, guard_phone as "guardPhone" from communities where id = $1${lock ? ' for update' : ''}`,
    [communityId],
  );
  return rows[0];
}

/** Datos del barrio: nombre, tipo, dirección y teléfono de la guardia. Los cambia quien lo configura. */
@Controller('communities/:communityId/profile')
export class CommunityProfileController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Get()
  async read(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, (tx) => profileOf(tx, communityId));
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'community.configure', communityId);
    const input = parseBody(profileSchema, body);
    if (input.guardPhone !== null && !/^\+?[0-9 ()-]{6,30}$/.test(input.guardPhone)) {
      throw new BadRequestException('El teléfono de la guardia va con números, y si querés con +, espacios, guiones o paréntesis.');
    }
    return this.db.withCommunity(communityId, async (tx) => {
      const before = await profileOf(tx, communityId, true);
      const changed = Object.fromEntries(
        KEYS.filter((key) => before[key] !== input[key]).map((key) => [key, { from: before[key], to: input[key] }]),
      );
      if (Object.keys(changed).length > 0) {
        await tx.query('update communities set name = $2, kind = $3, address = $4, guard_phone = $5 where id = $1', [
          communityId,
          input.name,
          input.kind,
          input.address,
          input.guardPhone,
        ]);
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'community.profile_update',
          entity: 'community',
          entityId: communityId,
          detail: { changed },
        });
      }
      return profileOf(tx, communityId);
    });
  }
}
