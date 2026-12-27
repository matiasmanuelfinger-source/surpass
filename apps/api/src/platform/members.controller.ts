import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { ACTIVATION_TTL_HOURS, PASSWORD_RESET_TTL_HOURS, hashActivationToken, newActivationToken } from '../auth/activation';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { Action, ROLES, Role, can, scopeOfRole } from '../authz/permissions';
import { PG_UNIQUE_VIOLATION, parseBody, pgErrorCode } from '../common/http';
import { Database } from '../db/database';
import { Mailer } from '../mail/mailer';
import { RESIDENT_KINDS, linkIsCurrent, orderByKind } from '../guard/guard-data';

const addMemberSchema = z.object({
  email: z.string().trim().email().max(254),
  fullName: z.string().trim().min(1).max(120),
  role: z.enum(ROLES),
});

const residentAccessSchema = z.object({
  personId: z.string().uuid(),
  email: z.string().trim().email().max(254).optional(),
});

/** Con cualquiera de estas acciones se gestionan usuarios; la segunda alcanza solo a la guardia. */
const MANAGE: Action[] = ['users.manage', 'users.manage_guards'];
/** Roles que puede dar y quitar quien solo tiene permiso para gestionar guardias. */
const GUARD_ROLES: readonly Role[] = ['guard', 'patrol_guard', 'shift_supervisor'];

/** Usuarios de un barrio: altas, bajas de rol y enlaces de activación de la cuenta. */
@Controller('communities/:communityId/members')
export class MembersController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
    private readonly mailer: Mailer,
  ) {}

  /**
   * Manda el enlace al correo de la persona, si hay correo configurado. Devuelve a qué dirección
   * salió, o null: entonces quien lo generó lo manda a mano.
   */
  private async mailLink(
    communityId: string,
    userId: string,
    token: string,
    kind: 'activation' | 'password_reset',
  ): Promise<string | null> {
    const page = kind === 'activation' ? '/activar' : '/cambiar-clave';
    const link = this.mailer.panelLink(`${page}?token=${encodeURIComponent(token)}`);
    if (!link) return null;
    const { rows } = await this.db.query<{ email: string; full_name: string; community: string }>(
      `select u.email, u.full_name, c.name as community from users u, communities c where u.id = $1 and c.id = $2`,
      [userId, communityId],
    );
    const person = rows[0];
    if (!person) return null;
    const [subject, text] =
      kind === 'activation'
        ? [
            `Activá tu cuenta de SurPass en ${person.community}`,
            `Hola, ${person.full_name}:\n\nLa administración de ${person.community} te dio una cuenta en SurPass. ` +
              `Para elegir tu contraseña y entrar, abrí este enlace:\n\n${link}\n\n` +
              `Vale ${ACTIVATION_TTL_HOURS} horas y sirve una sola vez. Si no esperabas este correo, ignoralo.\n`,
          ]
        : [
            `Cambiá tu contraseña de SurPass`,
            `Hola, ${person.full_name}:\n\nLa administración de ${person.community} generó un enlace para que elijas ` +
              `una contraseña nueva:\n\n${link}\n\nVale ${PASSWORD_RESET_TTL_HOURS} horas y sirve una sola vez. ` +
              `Tu contraseña actual sigue sirviendo hasta que lo uses. Si no lo pediste, avisale a la administración.\n`,
          ];
    return (await this.mailer.send(person.email, subject, text)) ? person.email : null;
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('communityId', ParseUUIDPipe) communityId: string) {
    await this.access.assertAny(user, MANAGE, communityId);
    // Un pedido de «olvidé mi contraseña» sigue abierto 72 horas o hasta que se le genera el enlace.
    const { rows } = await this.db.withCommunity(communityId, (tx) =>
      tx.query<{
        user_id: string;
        email: string;
        full_name: string;
        role: Role;
        activated: boolean;
        second_factor: boolean;
        password_help_at: Date | null;
      }>(
        `select u.id as user_id, u.email, u.full_name, ra.role, u.password_hash is not null as activated,
                u.totp_enabled_at is not null as second_factor,
                (select max(h.created_at) from password_help_requests h
                  where h.user_id = u.id and h.created_at > now() - interval '72 hours'
                    and not exists (select 1 from account_activations a
                                     where a.user_id = u.id and a.purpose = 'password_reset'
                                       and a.created_at >= h.created_at)) as password_help_at
           from role_assignments ra join users u on u.id = ra.user_id
          where ra.community_id = $1
          order by u.email, ra.role`,
        [communityId],
      ),
    );
    return rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      fullName: r.full_name,
      role: r.role,
      activated: r.activated,
      secondFactor: r.second_factor,
      passwordHelpAt: r.password_help_at?.toISOString() ?? null,
    }));
  }

  /** Da un rol del barrio a una persona. Si el correo no tiene usuario, lo crea sin contraseña. */
  @Post()
  async add(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    const granted = await this.access.assertAny(user, MANAGE, communityId);
    const input = parseBody(addMemberSchema, body);
    if (scopeOfRole(input.role) !== 'community') {
      throw new BadRequestException('Ese rol no se asigna dentro de un barrio');
    }
    if (!granted.has('users.manage') && !GUARD_ROLES.includes(input.role)) {
      throw new ForbiddenException('Solo podés dar de alta personal de guardia');
    }
    try {
      return await this.db.withCommunity(communityId, async (tx) => {
        const existing = await tx.query<{ id: string; email: string }>(
          'select id, email from users where lower(email) = lower($1)',
          [input.email],
        );
        const member =
          existing.rows[0] ??
          (
            await tx.query<{ id: string; email: string }>(
              'insert into users (email, full_name) values ($1, $2) returning id, email',
              [input.email, input.fullName],
            )
          ).rows[0];
        await tx.query(
          "insert into role_assignments (user_id, role, scope, community_id) values ($1, $2, 'community', $3)",
          [member.id, input.role, communityId],
        );
        await writeAudit(tx, {
          actorUserId: user.id,
          communityId,
          action: 'member.add',
          entity: 'user',
          entityId: member.id,
          detail: { role: input.role },
        });
        return { userId: member.id, email: member.email, role: input.role };
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new ConflictException('Esa persona ya tiene ese rol en el barrio');
      throw err;
    }
  }

  /**
   * Da acceso al portal a un residente del padrón: crea su cuenta (o usa la que ya tiene ese
   * correo), la une a su ficha y le da el rol de cada vínculo de residencia vigente. Sobre qué
   * UF puede actuar lo deciden siempre sus vínculos del padrón, no el rol.
   */
  @Post('residents')
  async addResident(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Body() body: unknown,
  ) {
    await this.access.assert(user, 'users.manage', communityId);
    const input = parseBody(residentAccessSchema, body);
    return this.db.withCommunity(communityId, async (tx) => {
      const found = await tx.query<{ full_name: string; email: string | null; user_id: string | null }>(
        'select full_name, email, user_id from persons where id = $1 for update',
        [input.personId],
      );
      const person = found.rows[0];
      if (!person) throw new NotFoundException('La persona no existe en este barrio');
      if (person.user_id) throw new ConflictException('Esa persona ya tiene acceso al portal.');
      const links = await tx.query<{ kind: Role }>(
        `select kind from (
           select distinct k.kind from lot_links k
            where k.person_id = $1 and k.kind = any($2::text[]) and ${linkIsCurrent('k')}) k
         order by ${orderByKind('k')}`,
        [input.personId, RESIDENT_KINDS],
      );
      const roles = links.rows.map((l) => l.kind);
      if (roles.length === 0) throw new ConflictException('Esa persona no es residente vigente de ninguna UF.');
      const email = input.email ?? person.email;
      if (!email) {
        throw new BadRequestException({
          message: 'Datos inválidos',
          errors: [{ field: 'email', message: 'Indicá el correo con el que la persona va a ingresar' }],
        });
      }

      const existing = await tx.query<{ id: string; email: string; activated: boolean }>(
        'select id, email, password_hash is not null as activated from users where lower(email) = lower($1)',
        [email],
      );
      const account =
        existing.rows[0] ??
        (
          await tx.query<{ id: string; email: string; activated: boolean }>(
            'insert into users (email, full_name) values ($1, $2) returning id, email, false as activated',
            [email, person.full_name],
          )
        ).rows[0];
      const taken = await tx.query('select 1 from persons where user_id = $1', [account.id]);
      if (taken.rows[0]) throw new ConflictException('Ese correo ya es de otra persona del padrón de este barrio.');

      await tx.query('update persons set user_id = $2, email = coalesce(email, $3) where id = $1', [
        input.personId,
        account.id,
        email,
      ]);
      for (const role of roles) {
        await tx.query(
          `insert into role_assignments (user_id, role, scope, community_id) values ($1, $2, 'community', $3)
           on conflict on constraint role_assignments_unique do nothing`,
          [account.id, role, communityId],
        );
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'member.portal_access',
        entity: 'user',
        entityId: account.id,
        detail: { personId: input.personId, roles },
      });
      return { userId: account.id, email: account.email, roles, activated: account.activated };
    });
  }

  /** Quita un rol. Como los roles se leen en cada pedido, la baja corta también las sesiones abiertas. */
  @Delete(':userId/roles/:role')
  @HttpCode(204)
  async removeRole(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('role') roleParam: string,
  ): Promise<void> {
    const granted = await this.access.assertAny(user, MANAGE, communityId);
    const role = ROLES.find((r) => r === roleParam);
    if (!role) throw new BadRequestException('Ese rol no existe');
    if (!granted.has('users.manage') && !GUARD_ROLES.includes(role)) {
      throw new ForbiddenException('Solo podés dar de baja personal de guardia');
    }
    if (userId === user.id) throw new ConflictException('No podés quitarte tu propio rol');
    await this.db.withCommunity(communityId, async (tx) => {
      const { rowCount } = await tx.query(
        'delete from role_assignments where user_id = $1 and role = $2 and community_id = $3',
        [userId, role, communityId],
      );
      if (rowCount === 0) throw new NotFoundException('Esa persona no tiene ese rol en este barrio');
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'member.remove',
        entity: 'user',
        entityId: userId,
        detail: { role },
      });
    });
  }

  /**
   * Genera el enlace con el que una persona dada de alta fija su contraseña. Quien lo genera se lo
   * hace llegar. Solo existe para cuentas sin contraseña, y un administrador de barrio solo puede
   * pedirlo para quien no tiene roles fuera de su barrio: así el enlace nunca abre más de lo que
   * ese administrador ya puede otorgar.
   */
  @Post(':userId/activation-link')
  async createActivationLink(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    const granted = await this.access.assertAny(user, MANAGE, communityId);
    const assignments = await this.db.query<{ role: Role; community_id: string | null }>(
      'select role, community_id from role_assignments where user_id = $1',
      [userId],
    );
    const here = assignments.rows.filter((a) => a.community_id === communityId);
    if (here.length === 0) throw new NotFoundException('Esa persona no es usuaria de este barrio');
    if (!granted.has('users.manage') && here.some((a) => !GUARD_ROLES.includes(a.role))) {
      throw new ForbiddenException('Solo podés activar cuentas del personal de guardia');
    }
    const account = await this.db.query<{ activated: boolean }>(
      'select password_hash is not null as activated from users where id = $1',
      [userId],
    );
    if (account.rows[0]?.activated) throw new ConflictException('Esa cuenta ya está activada');
    if (assignments.rows.length > here.length && !can(user.assignments, 'platform.manage')) {
      throw new ConflictException(
        'Esa persona tiene roles fuera de este barrio. Pedile la activación al soporte de SurPass.',
      );
    }

    const token = newActivationToken();
    const expiresAt = await this.db.withCommunity(communityId, async (tx) => {
      await tx.query('delete from account_activations where user_id = $1 and used_at is null', [userId]);
      const { rows } = await tx.query<{ expires_at: Date }>(
        `insert into account_activations (user_id, token_hash, created_by, expires_at)
         values ($1, $2, $3, now() + make_interval(hours => $4)) returning expires_at`,
        [userId, hashActivationToken(token), user.id, ACTIVATION_TTL_HOURS],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'member.activation_link',
        entity: 'user',
        entityId: userId,
      });
      return rows[0].expires_at.toISOString();
    });
    return { token, expiresAt, emailedTo: await this.mailLink(communityId, userId, token, 'activation') };
  }

  /**
   * Genera el enlace con el que una persona que olvidó su contraseña elige una nueva. Tiene los
   * mismos límites que el de activación, y dos más: nadie genera el de su propia cuenta (una sesión
   * robada no alcanza para quedarse con ella) y la contraseña actual sigue sirviendo hasta que el
   * enlace se usa, así generar uno no le corta el ingreso a nadie.
   */
  @Post(':userId/password-reset-link')
  async createPasswordResetLink(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    const granted = await this.access.assertAny(user, MANAGE, communityId);
    const assignments = await this.db.query<{ role: Role; community_id: string | null }>(
      'select role, community_id from role_assignments where user_id = $1',
      [userId],
    );
    const here = assignments.rows.filter((a) => a.community_id === communityId);
    if (here.length === 0) throw new NotFoundException('Esa persona no es usuaria de este barrio');
    if (!granted.has('users.manage') && here.some((a) => !GUARD_ROLES.includes(a.role))) {
      throw new ForbiddenException('Solo podés cambiar la contraseña del personal de guardia');
    }
    if (userId === user.id) {
      throw new ConflictException('No podés generar el enlace de tu propia cuenta. Pedíselo a otro administrador.');
    }
    const account = await this.db.query<{ activated: boolean }>(
      'select password_hash is not null as activated from users where id = $1',
      [userId],
    );
    if (!account.rows[0]?.activated) {
      throw new ConflictException('Esa cuenta todavía no está activada. Generale el enlace de activación.');
    }
    if (assignments.rows.length > here.length && !can(user.assignments, 'platform.manage')) {
      throw new ConflictException(
        'Esa persona tiene roles fuera de este barrio. Pedile el cambio de contraseña al soporte de SurPass.',
      );
    }

    const token = newActivationToken();
    const expiresAt = await this.db.withCommunity(communityId, async (tx) => {
      await tx.query('delete from account_activations where user_id = $1 and used_at is null', [userId]);
      const { rows } = await tx.query<{ expires_at: Date }>(
        `insert into account_activations (user_id, token_hash, created_by, expires_at, purpose)
         values ($1, $2, $3, now() + make_interval(hours => $4), 'password_reset') returning expires_at`,
        [userId, hashActivationToken(token), user.id, PASSWORD_RESET_TTL_HOURS],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'member.password_reset_link',
        entity: 'user',
        entityId: userId,
      });
      return rows[0].expires_at.toISOString();
    });
    return { token, expiresAt, emailedTo: await this.mailLink(communityId, userId, token, 'password_reset') };
  }

  /**
   * Cierra todas las sesiones abiertas de una persona sin cambiarle la contraseña: un teléfono
   * perdido, un puesto que quedó abierto. Tiene los mismos límites que el enlace para cambiar la
   * contraseña. Las propias se cierran desde Mi cuenta.
   */
  @Post(':userId/close-sessions')
  @HttpCode(204)
  async closeSessions(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ): Promise<void> {
    const granted = await this.access.assertAny(user, MANAGE, communityId);
    const assignments = await this.db.query<{ role: Role; community_id: string | null }>(
      'select role, community_id from role_assignments where user_id = $1',
      [userId],
    );
    const here = assignments.rows.filter((a) => a.community_id === communityId);
    if (here.length === 0) throw new NotFoundException('Esa persona no es usuaria de este barrio');
    if (!granted.has('users.manage') && here.some((a) => !GUARD_ROLES.includes(a.role))) {
      throw new ForbiddenException('Solo podés cerrar las sesiones del personal de guardia');
    }
    if (userId === user.id) throw new ConflictException('Esa es tu cuenta: cerrá tus sesiones desde Mi cuenta.');
    if (assignments.rows.length > here.length && !can(user.assignments, 'platform.manage')) {
      throw new ConflictException(
        'Esa persona tiene roles fuera de este barrio. Pedile el cierre de sesiones al soporte de SurPass.',
      );
    }
    await this.db.withCommunity(communityId, async (tx) => {
      const closed = await tx.query(
        'update users set session_version = session_version + 1 where id = $1 and password_hash is not null',
        [userId],
      );
      if (closed.rowCount === 0) {
        throw new ConflictException('Esa cuenta todavía no está activada: no tiene sesiones abiertas.');
      }
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'member.sessions_closed',
        entity: 'user',
        entityId: userId,
      });
    });
  }

  /**
   * Quita el doble factor de una persona que perdió el teléfono y sus códigos de recuperación.
   * Mismos límites que el enlace para cambiar la contraseña; nadie se lo quita a sí mismo. Cierra
   * sus sesiones: entra con la contraseña y, si se lo exigen, lo activa de nuevo.
   */
  @Post(':userId/reset-second-factor')
  @HttpCode(204)
  async resetSecondFactor(
    @CurrentUser() user: AuthUser,
    @Param('communityId', ParseUUIDPipe) communityId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ): Promise<void> {
    const granted = await this.access.assertAny(user, MANAGE, communityId);
    const assignments = await this.db.query<{ role: Role; community_id: string | null }>(
      'select role, community_id from role_assignments where user_id = $1',
      [userId],
    );
    const here = assignments.rows.filter((a) => a.community_id === communityId);
    if (here.length === 0) throw new NotFoundException('Esa persona no es usuaria de este barrio');
    if (!granted.has('users.manage') && here.some((a) => !GUARD_ROLES.includes(a.role))) {
      throw new ForbiddenException('Solo podés quitar el doble factor del personal de guardia');
    }
    if (userId === user.id) {
      throw new ConflictException('No podés quitar el doble factor de tu propia cuenta. Pedíselo a otro administrador.');
    }
    if (assignments.rows.length > here.length && !can(user.assignments, 'platform.manage')) {
      throw new ConflictException(
        'Esa persona tiene roles fuera de este barrio. Pedile al soporte de SurPass que le quite el doble factor.',
      );
    }
    await this.db.withCommunity(communityId, async (tx) => {
      const reset = await tx.query(
        `update users set totp_secret = null, totp_enabled_at = null, totp_last_step = null,
                session_version = session_version + 1
          where id = $1 and totp_enabled_at is not null`,
        [userId],
      );
      if (reset.rowCount === 0) throw new ConflictException('Esa persona no tiene el doble factor activado.');
      await tx.query('delete from recovery_codes where user_id = $1', [userId]);
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId,
        action: 'member.second_factor_reset',
        entity: 'user',
        entityId: userId,
      });
    });
  }
}
