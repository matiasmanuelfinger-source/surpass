import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/**
 * Grupo familiar de la UF: el titular (propietario o inquilino) carga desde el portal a su familia
 * y al personal de la casa, y le da acceso al portal a su familia. El grupo del inquilino dura lo
 * que dura su contrato, y mientras la UF está alquilada el propietario y su grupo no figuran como
 * residentes.
 */
describe('grupo familiar de la UF', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const persons: Record<string, string> = {};
  const links: Record<string, string> = {};
  let uf10: string;
  let uf30: string;
  let ufB: string;
  const today = localToday();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(30_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async (barrio: string, code = unique('UF')) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const newPerson = async (barrio: string, fullName: string, userId: string | null = null) =>
    (
      await sql(barrio, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
        barrio,
        fullName,
        userId,
      ])
    )[0].id;
  const link = async (barrio: string, lotId: string, personId: string, kind: string, validUntil: string | null = null) =>
    (
      await sql(
        barrio,
        'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5) returning id',
        [barrio, lotId, personId, kind, validUntil],
      )
    )[0].id;
  const resident = async (
    name: string,
    opts: { barrio?: string; lotId: string; kind: 'owner' | 'cohabitant' | 'tenant'; fullName: string; validUntil?: string },
  ) => {
    const barrio = opts.barrio ?? barrioA;
    users[name] = await createUser(db, { role: opts.kind, communityId: barrio });
    persons[name] = await newPerson(barrio, opts.fullName, users[name].id);
    links[name] = await link(barrio, opts.lotId, persons[name], opts.kind, opts.validUntil ?? null);
    tokens[name] = await login(app, users[name]);
  };

  type Member = {
    linkId: string;
    personId: string;
    fullName: string;
    documentNumber: string | null;
    phone: string | null;
    kind: string;
    addedBy: string;
    portal: { state: string; userId: string | null };
  };
  const group = (who: string, lotId: string, barrio = barrioA) =>
    api().get(`${base(barrio)}/lots/${lotId}/household`).set(as(who));
  const membersOf = async (who: string, lotId: string) => (await group(who, lotId).expect(200)).body.members as Member[];
  const add = (who: string, lotId: string, body: Record<string, unknown>, barrio = barrioA) =>
    api().post(`${base(barrio)}/lots/${lotId}/household`).set(as(who)).send(body);
  const added = async (who: string, lotId: string, body: Record<string, unknown>) => {
    const res = await add(who, lotId, body);
    expect(res.status).toBe(201);
    return res.body as Member;
  };
  const remove = (who: string, lotId: string, linkId: string) =>
    api().delete(`${base()}/lots/${lotId}/household/${linkId}`).set(as(who));
  const giveAccess = (who: string, lotId: string, linkId: string, email: string) =>
    api().post(`${base()}/lots/${lotId}/household/${linkId}/portal-access`).set(as(who)).send({ email });
  const portalLots = async (who: string) =>
    ((await api().get(`${base()}/portal`).set(as(who)).expect(200)).body.lots as { lotId: string; canManageHousehold: boolean }[]);
  const isCurrent = async (linkId: string) =>
    (await sql<{ current: boolean }>(barrioA, 'select lot_link_current(k) as current from lot_links k where k.id = $1', [linkId]))[0]
      .current;
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Grupos' });
    barrioB = await createCommunity(db);
    uf10 = await newLot(barrioA, '10');
    uf30 = await newLot(barrioA, '30');
    ufB = await newLot(barrioB, '10');

    users.adminA = await createUser(db, { role: 'community_admin', communityId: barrioA });
    tokens.adminA = await login(app, users.adminA);
    await resident('ownerA', { lotId: uf10, kind: 'owner', fullName: 'Olga Titular' });
    await resident('coOwnerA', { lotId: uf10, kind: 'owner', fullName: 'Oscar Cotitular' });
    await resident('cohabA', { lotId: uf10, kind: 'cohabitant', fullName: 'Carlos Conviviente' });
    await resident('owner30', { lotId: uf30, kind: 'owner', fullName: 'Rita Otra UF' });
    await resident('ownerB', { barrio: barrioB, lotId: ufB, kind: 'owner', fullName: 'Vecina de Otro Barrio' });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('quién arma el grupo', () => {
    test('el portal le dice al titular que puede armar el grupo de su UF, y al conviviente no', async () => {
      expect((await portalLots('ownerA')).find((l) => l.lotId === uf10)?.canManageHousehold).toBe(true);
      expect((await portalLots('cohabA')).find((l) => l.lotId === uf10)?.canManageHousehold).toBe(false);
    });

    test('un conviviente no ve ni toca el grupo', async () => {
      await group('cohabA', uf10).expect(403);
      await add('cohabA', uf10, { fullName: 'Primo', kind: 'cohabitant' }).expect(403);
    });

    test('el titular de otra UF no ve ni toca este grupo', async () => {
      await group('owner30', uf10).expect(403);
      await add('owner30', uf10, { fullName: 'Intruso', kind: 'cohabitant' }).expect(403);
    });

    test('quien es propietario en otra UF y conviviente en esta no arma el grupo de esta', async () => {
      await link(barrioA, uf10, persons.owner30, 'cohabitant');
      await group('owner30', uf10).expect(403);
      await add('owner30', uf10, { fullName: 'Intruso', kind: 'cohabitant' }).expect(403);
    });

    test('la administración no usa el portal: arma el padrón desde su ficha', async () => {
      await group('adminA', uf10).expect(403);
    });

    test('una UF de otro barrio no existe para este barrio', async () => {
      await group('ownerA', ufB).expect(404);
      await group('ownerB', ufB, barrioA).expect(403);
    });
  });

  describe('sumar a la familia y al personal de la casa', () => {
    test('el titular suma a un familiar y queda en el padrón de la UF como conviviente de su grupo', async () => {
      const document = dni();
      const member = await added('ownerA', uf10, {
        fullName: '  Lucía Titular ',
        documentNumber: document,
        phone: '11 5555-0101',
        kind: 'cohabitant',
      });
      expect(member).toMatchObject({
        fullName: 'Lucía Titular',
        documentNumber: document,
        phone: '11 5555-0101',
        kind: 'cohabitant',
        addedBy: 'Olga Titular',
        portal: { state: 'none', userId: null },
      });
      expect((await membersOf('ownerA', uf10)).map((m) => m.fullName)).toContain('Lucía Titular');
      expect(await isCurrent(member.linkId)).toBe(true);

      const lot = (await api().get(`${base()}/lots/${uf10}`).set(as('adminA')).expect(200)).body;
      expect(lot.residents.find((r: { linkId: string }) => r.linkId === member.linkId)).toMatchObject({
        kind: 'cohabitant',
        householdOf: 'Olga Titular',
        current: true,
      });
      const audit = await auditOf('household.member_add');
      expect(audit.at(-1)).toMatchObject({
        actor_user_id: users.ownerA.id,
        detail: { personId: member.personId, kind: 'cohabitant' },
      });
    });

    test('el personal de la casa entra en el grupo como personal, no como residente', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Marta Casera', documentNumber: dni(), kind: 'employee' });
      expect(member.kind).toBe('employee');
      await giveAccess('ownerA', uf10, member.linkId, 'marta.casera@example.com').expect(409);
    });

    test('los dos propietarios ven y administran el mismo grupo', async () => {
      const member = await added('coOwnerA', uf10, { fullName: 'Tomás Cotitular', kind: 'cohabitant' });
      expect(member.addedBy).toBe('Oscar Cotitular');
      expect((await membersOf('ownerA', uf10)).map((m) => m.fullName)).toEqual(
        expect.arrayContaining(['Lucía Titular', 'Tomás Cotitular', 'Marta Casera']),
      );
      await remove('ownerA', uf10, member.linkId).expect(204);
    });

    test('solo se suman familiares o personal de la casa', async () => {
      for (const kind of ['owner', 'tenant', 'provider', 'jefe']) {
        await add('ownerA', uf10, { fullName: 'Alguien', kind }).expect(400);
      }
      await add('ownerA', uf10, { fullName: '   ', kind: 'cohabitant' }).expect(400);
      await add('ownerA', uf10, { fullName: 'Doc Malo', documentNumber: '12', kind: 'cohabitant' }).expect(400);
    });

    test('alguien que ya está en el padrón del barrio lo suma la administración, sin mostrar sus datos', async () => {
      const document = dni();
      await sql(barrioA, 'insert into persons (community_id, full_name, document_number) values ($1, $2, $3)', [
        barrioA,
        'Persona Existente',
        document,
      ]);
      const res = await add('ownerA', uf10, { fullName: 'Otro Nombre', documentNumber: document, kind: 'cohabitant' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona ya figura en el padrón del barrio. Pedile a la administración que la sume a tu UF.');
      expect(JSON.stringify(res.body)).not.toContain('Persona Existente');
    });

    test('quien no es titular de la UF ve solo su grupo: el que cargó la administración sin grupo no aparece', async () => {
      const members = await membersOf('ownerA', uf10);
      expect(members.map((m) => m.fullName)).not.toContain('Carlos Conviviente');
      expect(members.map((m) => m.fullName)).not.toContain('Olga Titular');
    });
  });

  describe('quitar a alguien del grupo', () => {
    test('el titular quita a un familiar: deja de figurar en la UF y queda auditado', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Pablo Sevá', kind: 'cohabitant' });
      await remove('ownerA', uf10, member.linkId).expect(204);
      expect((await membersOf('ownerA', uf10)).map((m) => m.linkId)).not.toContain(member.linkId);
      expect(await sql(barrioA, 'select id from lot_links where id = $1', [member.linkId])).toHaveLength(0);
      expect((await auditOf('household.member_remove')).at(-1)?.detail).toMatchObject({ personId: member.personId });
    });

    test('no se puede quitar al titular ni a quien cargó la administración fuera del grupo', async () => {
      await remove('ownerA', uf10, links.coOwnerA).expect(404);
      await remove('ownerA', uf10, links.cohabA).expect(404);
      await remove('ownerA', uf10, links.ownerA).expect(404);
    });

    test('el titular de otra UF no quita a nadie de este grupo', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Nadia Firme', kind: 'cohabitant' });
      await remove('owner30', uf10, member.linkId).expect(403);
      await remove('owner30', uf30, member.linkId).expect(404);
      await remove('cohabA', uf10, member.linkId).expect(403);
    });

    test('quitar a un familiar con portal le quita también el rol de conviviente', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Fede Conportal', kind: 'cohabitant' });
      const access = await giveAccess('ownerA', uf10, member.linkId, `${unique('fede')}@example.com`).expect(201);
      await remove('ownerA', uf10, member.linkId).expect(204);
      const roles = await db.query('select role from role_assignments where user_id = $1', [access.body.userId]);
      expect(roles.rows).toHaveLength(0);
    });
  });

  describe('acceso al portal para la familia', () => {
    let member: Member;
    let email: string;

    beforeAll(async () => {
      member = await added('ownerA', uf10, { fullName: 'Juana Hija', documentNumber: dni(), kind: 'cohabitant' });
      email = `${unique('juana')}@example.com`;
    });

    test('el titular le da acceso al portal y recibe el enlace de activación para mandárselo', async () => {
      const res = await giveAccess('ownerA', uf10, member.linkId, email).expect(201);
      expect(res.body).toMatchObject({ email, userId: expect.any(String), token: expect.any(String), expiresAt: expect.any(String) });
      const roles = await db.query<{ role: string; community_id: string }>(
        'select role, community_id from role_assignments where user_id = $1',
        [res.body.userId],
      );
      expect(roles.rows).toEqual([{ role: 'cohabitant', community_id: barrioA }]);
      expect((await membersOf('ownerA', uf10)).find((m) => m.linkId === member.linkId)?.portal).toEqual({
        state: 'pending',
        userId: res.body.userId,
      });
      expect((await auditOf('household.portal_access')).at(-1)?.detail).toMatchObject({ personId: member.personId });

      await api().post('/auth/activate').send({ token: res.body.token, password: 'una clave de la hija' }).expect(200);
      const session = await api().post('/auth/login').send({ email, password: 'una clave de la hija' }).expect(200);
      const lots = (await api().get(`${base()}/portal`).set({ Authorization: `Bearer ${session.body.accessToken}` }).expect(200))
        .body.lots;
      expect(lots.map((l: { lotId: string }) => l.lotId)).toEqual([uf10]);
    });

    test('no se le da acceso dos veces ni con un correo que ya tiene cuenta', async () => {
      await giveAccess('ownerA', uf10, member.linkId, `${unique('otra')}@example.com`).expect(409);
      const other = await added('ownerA', uf10, { fullName: 'Beto Hijo', kind: 'cohabitant' });
      const res = await giveAccess('ownerA', uf10, other.linkId, users.owner30.email);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese correo ya tiene cuenta en SurPass. Pedile a la administración que le dé el acceso.');
      await giveAccess('ownerA', uf10, other.linkId, 'no es un correo').expect(400);
    });

    test('si no lo usó, el titular genera un enlace nuevo; si ya entró, no', async () => {
      const other = await added('ownerA', uf10, { fullName: 'Ana Sobrina', kind: 'cohabitant' });
      const first = await giveAccess('ownerA', uf10, other.linkId, `${unique('ana')}@example.com`).expect(201);
      const again = await api()
        .post(`${base()}/lots/${uf10}/household/${other.linkId}/activation-link`)
        .set(as('ownerA'))
        .expect(201);
      expect(again.body.token).not.toBe(first.body.token);
      await api().post('/auth/activate').send({ token: first.body.token, password: 'una clave cualquiera' }).expect(400);

      await api()
        .post(`${base()}/lots/${uf10}/household/${member.linkId}/activation-link`)
        .set(as('ownerA'))
        .expect(409);
    });

    test('si la cuenta tiene otros roles, el enlace lo genera la administración', async () => {
      const other = await added('ownerA', uf10, { fullName: 'Gastón Guardia', kind: 'cohabitant' });
      const access = await giveAccess('ownerA', uf10, other.linkId, `${unique('gaston')}@example.com`).expect(201);
      await db.query(`insert into role_assignments (user_id, role, scope, community_id) values ($1, 'guard', 'community', $2)`, [
        access.body.userId,
        barrioA,
      ]);
      const res = await api()
        .post(`${base()}/lots/${uf10}/household/${other.linkId}/activation-link`)
        .set(as('ownerA'))
        .expect(409);
      expect(res.body.message).toBe('Esa persona tiene otros roles en SurPass. Pedile el enlace a la administración.');
    });

    test('nadie de otra UF genera el enlace de alguien de este grupo', async () => {
      await api()
        .post(`${base()}/lots/${uf10}/household/${member.linkId}/activation-link`)
        .set(as('owner30'))
        .expect(403);
    });
  });

  describe('UF alquilada', () => {
    let uf: string;
    let ownerFamily: Member;
    let tenantFamily: Member;
    let adminLoaded: string;

    beforeAll(async () => {
      uf = await newLot(barrioA);
      await resident('ownerR', { lotId: uf, kind: 'owner', fullName: 'Pedro Propietario' });
      ownerFamily = await added('ownerR', uf, { fullName: 'Paula Propietaria', kind: 'cohabitant' });
      adminLoaded = await link(barrioA, uf, await newPerson(barrioA, 'Cecilia Sin Grupo'), 'cohabitant');
      await resident('tenantR', { lotId: uf, kind: 'tenant', fullName: 'Iris Inquilina', validUntil: addDays(today, 90) });
    });

    test('mientras dura el contrato, el propietario y su grupo dejan de figurar como residentes', async () => {
      expect(await isCurrent(links.ownerR)).toBe(false);
      expect(await isCurrent(ownerFamily.linkId)).toBe(false);
      expect((await portalLots('ownerR')).map((l) => l.lotId)).not.toContain(uf);
      await group('ownerR', uf).expect(403);
      await api()
        .post(`${base()}/lots/${uf}/authorizations`)
        .set(as('ownerR'))
        .send({ kind: 'single', guestName: 'Visita', date: today })
        .expect(403);
    });

    test('quien cargó la administración sin grupo sigue como lo cargó', async () => {
      expect(await isCurrent(adminLoaded)).toBe(true);
    });

    test('el inquilino arma su propio grupo, que no ve el del propietario', async () => {
      expect((await portalLots('tenantR')).find((l) => l.lotId === uf)?.canManageHousehold).toBe(true);
      tenantFamily = await added('tenantR', uf, { fullName: 'Iván Inquilino', kind: 'cohabitant' });
      expect(tenantFamily.addedBy).toBe('Iris Inquilina');
      expect(await isCurrent(tenantFamily.linkId)).toBe(true);
      expect((await membersOf('tenantR', uf)).map((m) => m.fullName)).toEqual(['Iván Inquilino']);
      await remove('tenantR', uf, ownerFamily.linkId).expect(404);
    });

    test('si la administración extiende el contrato, el grupo del inquilino lo acompaña', async () => {
      await sql(barrioA, 'update lot_links set valid_until = $2 where id = $1', [links.tenantR, addDays(today, 400)]);
      expect(await isCurrent(tenantFamily.linkId)).toBe(true);
    });

    test('al vencer el contrato cae el grupo del inquilino y vuelven el propietario y el suyo', async () => {
      await sql(barrioA, 'update lot_links set valid_until = $2 where id = $1', [links.tenantR, addDays(today, -1)]);
      expect(await isCurrent(links.tenantR)).toBe(false);
      expect(await isCurrent(tenantFamily.linkId)).toBe(false);
      expect(await isCurrent(links.ownerR)).toBe(true);
      expect(await isCurrent(ownerFamily.linkId)).toBe(true);
      expect((await portalLots('ownerR')).map((l) => l.lotId)).toContain(uf);
      await group('tenantR', uf).expect(403);
    });

    test('el inquilino que llega después no ve el grupo del anterior', async () => {
      await resident('nextTenant', { lotId: uf, kind: 'tenant', fullName: 'Nora Nueva', validUntil: addDays(today, 365) });
      expect(await membersOf('nextTenant', uf)).toEqual([]);
      await remove('nextTenant', uf, tenantFamily.linkId).expect(404);
      await sql(barrioA, 'update lot_links set valid_until = $2 where id = $1', [links.nextTenant, addDays(today, -1)]);
    });

    test('un contrato que todavía no empezó no saca al propietario', async () => {
      const later = await link(barrioA, uf, await newPerson(barrioA, 'Futuro Inquilino'), 'tenant');
      await sql(barrioA, 'update lot_links set valid_from = $2 where id = $1', [later, addDays(today, 30)]);
      expect(await isCurrent(links.ownerR)).toBe(true);
    });
  });

  describe('integridad del grupo en la base', () => {
    const insertMember = (lotId: string, headLinkId: string, kind = 'cohabitant') =>
      newPerson(barrioA, 'Integridad ' + unique('p')).then((personId) =>
        sql(
          barrioA,
          'insert into lot_links (community_id, lot_id, person_id, kind, household_link_id) values ($1, $2, $3, $4, $5)',
          [barrioA, lotId, personId, kind, headLinkId],
        ),
      );

    test('el grupo es de un propietario o un inquilino', async () => {
      await expect(insertMember(uf10, links.cohabA)).rejects.toThrow(/grupo/);
    });

    test('el grupo es de la misma UF', async () => {
      await expect(insertMember(uf30, links.ownerA)).rejects.toThrow(/grupo/);
    });

    test('en un grupo solo entran convivientes y personal de la casa', async () => {
      await expect(insertMember(uf10, links.ownerA, 'tenant')).rejects.toThrow(/grupo/);
      await expect(insertMember(uf10, links.ownerA, 'employee')).resolves.toBeDefined();
    });
  });
});
