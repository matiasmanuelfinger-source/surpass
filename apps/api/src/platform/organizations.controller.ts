import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { writeAudit } from '../audit/audit';
import { AuthUser, CurrentUser } from '../auth/current-user';
import { AccessService } from '../authz/access.service';
import { parseBody } from '../common/http';
import { Database } from '../db/database';

const createSchema = z.object({ name: z.string().trim().min(1).max(120) });

@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly db: Database,
    private readonly access: AccessService,
  ) {}

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    this.access.assertPlatform(user, 'platform.manage');
    const { name } = parseBody(createSchema, body);
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string; name: string }>(
        'insert into organizations (name) values ($1) returning id, name',
        [name],
      );
      await writeAudit(tx, {
        actorUserId: user.id,
        communityId: null,
        action: 'organization.create',
        entity: 'organization',
        entityId: rows[0].id,
        detail: { name },
      });
      return rows[0];
    });
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    this.access.assertPlatform(user, 'platform.manage');
    const { rows } = await this.db.query<{ id: string; name: string }>('select id, name from organizations order by name');
    return rows;
  }
}
