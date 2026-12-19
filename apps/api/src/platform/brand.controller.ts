import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser, Public } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { ACTIONS, Action } from '../authz/permissions';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database, Tx } from '../db/database';
import { RESERVED_SLUGS, colorProblem, parseLogo } from './brand';

const hex = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, 'Escribí el color como #RRGGBB, por ejemplo #123a5c.');
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

const brandSchema = z
  .object({
    loginSlug: z
      .string()
      .trim()
      .regex(SLUG, 'La dirección va en minúsculas, con letras, números y guiones, de 3 a 40 caracteres.')
      .refine((v) => !RESERVED_SLUGS.has(v), 'Esa dirección está reservada. Elegí otra.')
      .nullish()
      .transform((v) => v ?? null),
    color: hex.nullish().transform((v) => v ?? null),
    accent: hex.nullish().transform((v) => v ?? null),
  })
  .strict();
const logoSchema = z.object({ dataUrl: z.string().max(500_000) }).strict();

const SLUG_TAKEN = 'Esa dirección ya la usa otro barrio. Elegí otra.';
const NO_LOGO = 'El barrio no tiene logo cargado.';
/** Cualquier acción en el barrio alcanza para ver su logo: es lo que muestra el panel a todos. */
const ANY_ROLE = ACTIONS.filter((a): a is Action => a !== 'platform.manage');

interface BrandRow {
  name: string;
  login_slug: string | null;
  brand_color: string | null;
  accent_color: string | null;
}

async function logoOf(tx: Tx) {
  const { rows } = await tx.query<{ version: number; width: number; height: number; uploadedAt: Date; uploadedByName: string }>(
    `select c.logo_version::float8 as version, l.width, l.height, l.uploaded_at as "uploadedAt",
            l.uploaded_by_name as "uploadedByName"
       from community_logos l join communities c on c.id = l.community_id`,
  );
  return rows[0] ?? null;
}

/**
 * Marca del barrio: color del panel, color de acento, logo y dirección de su pantalla de ingreso.
 * La cambia quien configura el barrio (administración y soporte).
 */
@Controller('communities/:communityId/brand')
export class BrandController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  private async view(tx: Tx, communityId: string) {
    const { rows } = await tx.query<BrandRow>(
      'select name, login_slug, brand_color, accent_color from communities where id = $1',
      [communityId],
    );
    const r = rows[0];
    return { name: r.name, loginSlug: r.login_slug, color: r.brand_color, accent: r.accent_color, logo: await logoOf(tx) };
  }

  @Get()
  async read(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, (tx) => this.view(tx, communityId));
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'community.configure', communityId);
    const input = parseBody(brandSchema, body);
    const problem = colorProblem(input.color, input.accent);
    if (problem) throw new BadRequestException(problem);
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const { rows } = await tx.query<BrandRow>(
          'select name, login_slug, brand_color, accent_color from communities where id = $1 for update',
          [communityId],
        );
        const before = { loginSlug: rows[0].login_slug, color: rows[0].brand_color, accent: rows[0].accent_color };
        // En la auditoría, con los nombres que dice la pantalla.
        const AUDIT_KEY = { loginSlug: 'loginSlug', color: 'brandColor', accent: 'accentColor' } as const;
        const changed = Object.fromEntries(
          (['loginSlug', 'color', 'accent'] as const)
            .filter((key) => before[key] !== input[key])
            .map((key) => [AUDIT_KEY[key], { from: before[key], to: input[key] }]),
        );
        await tx.query('update communities set login_slug = $2, brand_color = $3, accent_color = $4 where id = $1', [
          communityId,
          input.loginSlug,
          input.color,
          input.accent,
        ]);
        if (Object.keys(changed).length > 0) {
          await writeAudit(tx, {
            actorUserId: user.id,
            communityId,
            action: 'community.brand_update',
            entity: 'community',
            entityId: communityId,
            detail: { changed },
          });
        }
        return this.view(tx, communityId);
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException(SLUG_TAKEN);
      throw err;
    }
  }

  @Post('logo')
  async upload(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string, @Body() body: unknown) {
    await this.access.assert(user, 'community.configure', communityId);
    const { bytes, width, height } = parseLogo(parseBody(logoSchema, body).dataUrl);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rowCount } = await tx.query('delete from community_logos');
      await tx.query(
        `insert into community_logos (community_id, content, width, height, uploaded_by, uploaded_by_name)
         select $1, $2, $3, $4, u.id, u.full_name from users u where u.id = $5`,
        [communityId, bytes, width, height, user.id],
      );
      // Siempre mayor que la anterior, aunque dos cargas caigan en el mismo milisegundo.
      await tx.query(
        `update communities
            set logo_version = greatest(coalesce(logo_version, 0) + 1, (extract(epoch from clock_timestamp()) * 1000)::bigint)
          where id = $1`,
        [communityId],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'community.logo_upload',
        entity: 'community',
        entityId: communityId,
        detail: { replacedLogo: (rowCount ?? 0) > 0 },
      });
      return this.view(tx, communityId);
    });
  }

  @Delete('logo')
  async remove(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assert(user, 'community.configure', communityId);
    return this.db.withCommunity(communityId, async (tx) => {
      const { rowCount } = await tx.query('delete from community_logos');
      if (!rowCount) throw new NotFoundException(NO_LOGO);
      await tx.query('update communities set logo_version = null where id = $1', [communityId]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'community.logo_remove',
        entity: 'community',
        entityId: communityId,
      });
      return this.view(tx, communityId);
    });
  }

  /** El logo para el panel: lo ve cualquiera con un rol en el barrio. */
  @Get('logo')
  @Header('Cache-Control', 'private, max-age=3600')
  async logo(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, ANY_ROLE, communityId);
    const content = await this.db.withCommunity(communityId, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer }>('select content from community_logos');
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException(NO_LOGO);
    return new StreamableFile(content, { type: 'image/png', disposition: 'inline; filename="logo.png"' });
  }
}

/**
 * Pantalla de ingreso de un barrio (`/ingresar/<dirección>`), sin sesión: nombre, colores y logo,
 * nada más. Una dirección que no existe o que el barrio dejó de usar es 404.
 */
@Controller('public/brand')
export class PublicBrandController {
  constructor(private readonly db: Database) {}

  private async communityOf(slug: string): Promise<BrandRow & { id: string; logo_version: string | null }> {
    if (!SLUG.test(slug)) throw new NotFoundException('No hay un barrio con esa dirección');
    const { rows } = await this.db.query<BrandRow & { id: string; logo_version: string | null }>(
      'select id, name, login_slug, brand_color, accent_color, logo_version from communities where login_slug = $1',
      [slug],
    );
    if (!rows[0]) throw new NotFoundException('No hay un barrio con esa dirección');
    return rows[0];
  }

  @Public()
  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  async brand(@Param('slug') slug: string) {
    const community = await this.communityOf(slug);
    return {
      name: community.name,
      color: community.brand_color,
      accent: community.accent_color,
      logoVersion: community.logo_version === null ? null : Number(community.logo_version),
    };
  }

  @Public()
  @Get(':slug/logo')
  @Header('Cache-Control', 'public, max-age=3600')
  async logo(@Param('slug') slug: string) {
    const community = await this.communityOf(slug);
    const content = await this.db.withCommunity(community.id, async (tx) => {
      const { rows } = await tx.query<{ content: Buffer }>('select content from community_logos');
      return rows[0]?.content;
    });
    if (!content) throw new NotFoundException(NO_LOGO);
    return new StreamableFile(content, { type: 'image/png', disposition: 'inline; filename="logo.png"' });
  }
}
