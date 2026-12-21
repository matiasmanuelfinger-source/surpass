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

  describe('la administración arma el grupo de quien cargó sin grupo', () => {
    const assign = (who: string, linkId: string, headLinkId: string | null, lotId = uf10) =>
      api().put(`${base()}/lots/${lotId}/residents/${linkId}/household`).set(as(who)).send({ headLinkId });
    const loose = async (kind = 'cohabitant', lotId = uf10) => {
      const personId = await newPerson(barrioA, 'Suelto ' + unique('p'));
      return { personId, linkId: await link(barrioA, lotId, personId, kind) };
    };
    const residentOf = async (linkId: string, lotId = uf10) =>
      ((await api().get(`${base()}/lots/${lotId}`).set(as('adminA')).expect(200)).body.residents as Record<string, unknown>[]).find(
        (r) => r.linkId === linkId,
      );

    test('lo suma al grupo de un titular: el titular lo ve y queda auditado', async () => {
      const { personId, linkId } = await loose();
      const res = await assign('adminA', linkId, links.ownerA);
      expect(res.status).toBe(200);
      expect(await residentOf(linkId)).toMatchObject({ householdLinkId: links.ownerA, householdOf: 'Olga Titular' });
      expect((await membersOf('ownerA', uf10)).map((m) => m.personId)).toContain(personId);
      expect((await auditOf('resident.household')).at(-1)).toMatchObject({
        actor_user_id: users.adminA.id,
        detail: { personId, headPersonId: persons.ownerA },
      });
    });

    test('lo saca del grupo: sigue en la UF, pero el titular ya no lo ve', async () => {
      const { personId, linkId } = await loose('employee');
      await assign('adminA', linkId, links.ownerA).expect(200);
      await assign('adminA', linkId, null).expect(200);
      expect(await residentOf(linkId)).toMatchObject({ householdLinkId: null, householdOf: null });
      expect((await membersOf('ownerA', uf10)).map((m) => m.personId)).not.toContain(personId);
    });

    test('el grupo es de un propietario o un inquilino vigente de la misma UF', async () => {
      const { linkId } = await loose();
      for (const head of [links.cohabA, links.owner30]) {
        const res = await assign('adminA', linkId, head);
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('El grupo es de un propietario o un inquilino vigente de esta UF.');
      }
    });

    test('al grupo entran solo convivientes y personal de la casa', async () => {
      const res = await assign('adminA', links.coOwnerA, links.ownerA);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Al grupo de un titular entran convivientes y personal de la casa.');
    });

    test('el titular y el vecino no lo hacen desde el padrón', async () => {
      const { linkId } = await loose();
      await assign('ownerA', linkId, links.ownerA).expect(403);
      await assign('adminA', linkId, 'x').expect(400);
    });
  });

  describe('el titular corrige los datos de su grupo', () => {
    const fix = (who: string, linkId: string, body: Record<string, unknown>, lotId = uf10) =>
      api().patch(`${base()}/lots/${lotId}/household/${linkId}`).set(as(who)).send(body);

    test('corrige el nombre, el teléfono y la fecha de nacimiento, y queda auditado', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Pepe Mal Escrito', kind: 'cohabitant' });
      const res = await fix('ownerA', member.linkId, { fullName: 'Pepe Bien Escrito', phone: '11 4000-1234', birthDate: '2010-04-01' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ fullName: 'Pepe Bien Escrito', phone: '11 4000-1234', birthDate: '2010-04-01' });
      expect((await auditOf('household.member_update')).at(-1)).toMatchObject({
        actor_user_id: users.ownerA.id,
        detail: { personId: member.personId, fields: ['fullName', 'phone', 'birthDate'] },
      });
      // Lo que no se manda no cambia.
      expect((await fix('ownerA', member.linkId, { phone: null }).expect(200)).body).toMatchObject({
        fullName: 'Pepe Bien Escrito',
        phone: null,
        birthDate: '2010-04-01',
      });
    });

    test('carga el documento si faltaba, pero uno ya cargado lo corrige la administración', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Sin Documento', kind: 'cohabitant' });
      const document = dni();
      expect((await fix('ownerA', member.linkId, { documentNumber: document }).expect(200)).body.documentNumber).toBe(document);
      const again = await fix('ownerA', member.linkId, { documentNumber: dni() });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('El documento ya cargado lo corrige la administración.');
    });

    test('un documento que ya es de otra persona del barrio no se acepta', async () => {
      const taken = dni();
      await added('ownerA', uf10, { fullName: 'Con Documento', documentNumber: taken, kind: 'cohabitant' });
      const member = await added('ownerA', uf10, { fullName: 'Otro Sin Documento', kind: 'cohabitant' });
      const res = await fix('ownerA', member.linkId, { documentNumber: taken });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Esa persona ya figura en el padrón del barrio. Pedile a la administración que la sume a tu UF.',
      );
    });

    test('a quien también figura en otra UF lo corrige la administración', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Doble UF', kind: 'cohabitant' });
      await link(barrioA, uf30, member.personId, 'employee');
      const res = await fix('ownerA', member.linkId, { fullName: 'Doble UF Corregido' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona figura también en otra UF: sus datos los corrige la administración.');
    });

    test('no corrige a quien no es de su grupo, y el conviviente no corrige a nadie', async () => {
      const member = await added('ownerA', uf10, { fullName: 'Del Grupo', kind: 'cohabitant' });
      expect((await fix('ownerA', links.cohabA, { fullName: 'X' })).status).toBe(404);
      expect((await fix('owner30', member.linkId, { fullName: 'X' }, uf30)).status).toBe(404);
      expect((await fix('cohabA', member.linkId, { fullName: 'X' })).status).toBe(403);
      expect((await fix('ownerA', member.linkId, {})).status).toBe(400);
    });
  });

  describe('el propietario habilita a un familiar a crear autorizaciones permanentes', () => {
    let uf: string;
    let family: Member;
    let houseStaff: Member;
    const permanent = () => ({
      kind: 'permanent',
      guestName: 'Jardinero ' + unique('p'),
      category: 'employee',
      weekdays: [1, 2, 3, 4, 5],
      timeFrom: '08:00',
      timeUntil: '17:00',
    });
    const invite = (who: string) => api().post(`${base()}/lots/${uf}/authorizations`).set(as(who)).send(permanent());
    const allow = (who: string, linkId: string, allowed: unknown) =>
      api().put(`${base()}/lots/${uf}/household/${linkId}/permanent-authorizations`).set(as(who)).send({ allowed });
    const canPermanent = async (who: string) =>
      ((await api().get(`${base()}/portal`).set(as(who)).expect(200)).body.lots as {
        lotId: string;
        canAuthorizePermanent: boolean;
      }[]).find((l) => l.lotId === uf)?.canAuthorizePermanent;

    beforeAll(async () => {
      uf = await newLot(barrioA, unique('UFP'));
      await resident('ownerP', { lotId: uf, kind: 'owner', fullName: 'Paula Propietaria' });
      family = await added('ownerP', uf, { fullName: 'Pedro Hijo', kind: 'cohabitant' });
      houseStaff = await added('ownerP', uf, { fullName: 'Paca Casera', kind: 'employee' });
      // Pedro tiene su cuenta en el portal, como cuando el titular le dio acceso y la activó.
      users.familyP = await createUser(db, { role: 'cohabitant', communityId: barrioA });
      await sql(barrioA, 'update persons set user_id = $2 where id = $1', [family.personId, users.familyP.id]);
      tokens.familyP = await login(app, users.familyP);
    });

    test('de entrada, el familiar no crea permanentes', async () => {
      expect(family).toMatchObject({ mayAuthorizePermanent: false });
      expect(await canPermanent('familyP')).toBe(false);
      const res = await invite('familyP').expect(403);
      expect(res.body.message).toBe(
        'Solo el titular de la UF, o el familiar que habilite el propietario, crea autorizaciones permanentes.',
      );
    });

    test('el propietario lo habilita y desde ahí las crea; queda en la auditoría', async () => {
      const res = await allow('ownerP', family.linkId, true).expect(200);
      expect(res.body).toMatchObject({ linkId: family.linkId, mayAuthorizePermanent: true });
      expect((await membersOf('ownerP', uf)).find((m) => m.linkId === family.linkId)).toMatchObject({
        mayAuthorizePermanent: true,
      });
      expect(await canPermanent('familyP')).toBe(true);
      await invite('familyP').expect(201);
      const audit = await auditOf('household.permanent_grant');
      expect(audit.at(-1)).toMatchObject({
        actor_user_id: users.ownerP.id,
        detail: { personId: family.personId, allowed: true },
      });
    });

    test('al quitarle el permiso no crea más, y las que ya creó siguen hasta que alguien las anule', async () => {
      const before = await api().get(`${base()}/lots/${uf}/authorizations`).set(as('ownerP')).expect(200);
      const mine = before.body.filter((a: { createdByName: string }) => a.createdByName === 'Pedro Hijo');
      expect(mine).toHaveLength(1);
      await allow('ownerP', family.linkId, false).expect(200);
      expect(await canPermanent('familyP')).toBe(false);
      await invite('familyP').expect(403);
      const after = await api().get(`${base()}/lots/${uf}/authorizations`).set(as('ownerP')).expect(200);
      expect(after.body.find((a: { id: string }) => a.id === mine[0].id)).toMatchObject({ revokedAt: null });
    });

    test('al personal de la casa no se le habilita', async () => {
      const res = await allow('ownerP', houseStaff.linkId, true).expect(409);
      expect(res.body.message).toBe('Las autorizaciones permanentes se habilitan a la familia, no al personal de la casa.');
    });

    test('el inquilino no habilita: él tampoco crea permanentes', async () => {
      const rented = await newLot(barrioA, unique('UFI'));
      await resident('tenantP', { lotId: rented, kind: 'tenant', fullName: 'Inés Inquilina' });
      const kid = await added('tenantP', rented, { fullName: 'Ian Hijo', kind: 'cohabitant' });
      const res = await api()
        .put(`${base()}/lots/${rented}/household/${kid.linkId}/permanent-authorizations`)
        .set(as('tenantP'))
        .send({ allowed: true })
        .expect(403);
      expect(res.body.message).toBe('Las autorizaciones permanentes las habilita el propietario.');
    });

    test('un conviviente, otra UF o alguien fuera del grupo no lo cambian', async () => {
      await allow('familyP', family.linkId, true).expect(403);
      await allow('owner30', family.linkId, true).expect(403);
      await allow('ownerP', links.cohabA, true).expect(404);
    });

    test('pide sí o no', async () => {
      await allow('ownerP', family.linkId, 'si').expect(400);
      await allow('ownerP', family.linkId, undefined).expect(400);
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

    test('solo un conviviente puede quedar habilitado para crear permanentes', async () => {
      await expect(
        sql(barrioA, 'update lot_links set may_authorize_permanent = true where id = $1', [links.ownerA]),
      ).rejects.toThrow(/lot_links_permanent_grant_check/);
    });
  });
});
