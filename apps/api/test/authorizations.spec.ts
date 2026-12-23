import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CredentialCodes } from '../src/authorizations/credential-codes';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import {
  TEST_JWT_SECRET,
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createTestApp,
  createUser,
  login,
  unique,
} from './helpers';

describe('invitaciones, autorizaciones y portal del propietario', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const persons: Record<string, string> = {};
  let lot10: string;
  let lot20: string;
  let lotB: string;
  let postA: string;
  const codes = new CredentialCodes(TEST_JWT_SECRET);
  const today = localToday();
  /** Día de la semana de hoy en Argentina: 1 es lunes y 7 es domingo. */
  const weekdayToday = ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  /** DNI de 8 dígitos distinto en cada llamada. */
  const dni = () => String(41_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async (barrio: string, code = unique('L')) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const newPerson = async (barrio: string, fullName: string, extra: { userId?: string; email?: string } = {}) =>
    (
      await sql(barrio, 'insert into persons (community_id, full_name, user_id, email) values ($1, $2, $3, $4) returning id', [
        barrio,
        fullName,
        extra.userId ?? null,
        extra.email ?? null,
      ])
    )[0].id;
  const link = (barrio: string, lotId: string, personId: string, kind: string, validUntil: string | null = null) =>
    sql(barrio, 'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)', [
      barrio,
      lotId,
      personId,
      kind,
      validUntil,
    ]);

  /** Usuario con rol de vecino, su ficha en el padrón y su vínculo con la UF. */
  const resident = async (
    name: string,
    opts: { barrio?: string; lotId: string; kind: 'owner' | 'cohabitant' | 'tenant'; fullName: string; validUntil?: string },
  ) => {
    const barrio = opts.barrio ?? barrioA;
    users[name] = await createUser(db, { role: opts.kind, communityId: barrio });
    persons[name] = await newPerson(barrio, opts.fullName, { userId: users[name].id });
    await link(barrio, opts.lotId, persons[name], opts.kind, opts.validUntil ?? null);
  };

  type Body = Record<string, unknown>;
  const invite = (who: string, lotId: string, body: Body, barrio = barrioA) =>
    api().post(`${base(barrio)}/lots/${lotId}/authorizations`).set(as(who)).send(body);
  const single = (extra: Body = {}): Body => ({ kind: 'single', guestName: 'Invitada ' + unique('i'), date: today, ...extra });
  const permanent = (extra: Body = {}): Body => ({
    kind: 'permanent',
    guestName: 'Personal ' + unique('p'),
    category: 'employee',
    weekdays: EVERY_DAY,
    timeFrom: '00:00',
    timeUntil: '23:59',
    ...extra,
  });
  /** Invitación creada por la titular de la UF 10. Devuelve lo que respondió la API. */
  const invited = async (body: Body = single(), who = 'ownerA', lotId = lot10) => {
    const res = await invite(who, lotId, body);
    expect(res.status).toBe(201);
    return res.body as { id: string; link: string; guestName: string; state: string } & Body;
  };
  const listOf = async (who: string, lotId = lot10) =>
    (await api().get(`${base()}/lots/${lotId}/authorizations`).set(as(who)).expect(200)).body as (Body & { id: string })[];
  const revoke = (who: string, authorizationId: string, barrio = barrioA) =>
    api().post(`${base(barrio)}/authorizations/${authorizationId}/revoke`).set(as(who));
  const publicGet = (token: string) => api().get(`/public/invitations/${token}`);
  const publicFill = (token: string, body: Body) => api().post(`/public/invitations/${token}/guest`).send(body);
  const lookup = (who: string, query: string, barrio = barrioA) =>
    api().post(`${base(barrio)}/guard/lookup`).set(as(who)).send({ query });
  const enter = (who: string, body: Body, barrio = barrioA) =>
    api().post(`${base(barrio)}/movements/entries`).set(as(who)).send(body);
  const leave = (who: string, entryId: string) => api().post(`${base()}/movements/exits`).set(as(who)).send({ entryId });
  /** Ingreso de la guardia con una autorización, con los datos que declaró quien invitó. */
  const enterWith = (authorization: Body, extra: Body = {}, who = 'guardA') =>
    enter(who, {
      authorizationId: authorization.id,
      lotId: authorization.lotId,
      visitor: { fullName: authorization.guestName, documentNumber: authorization.guestDocument ?? null },
      ...extra,
    });

  /** Autorización cargada directo en la base, para fechas que la API no deja crear. */
  const stored = async (columns: Body) => {
    const row: Body = {
      community_id: barrioA,
      lot_id: lot10,
      kind: 'single',
      guest_name: 'Invitada ' + unique('s'),
      valid_from: today,
      valid_until: today,
      max_uses: 1,
      created_by_user_id: users.ownerA.id,
      created_by_person_id: persons.ownerA,
      created_by_name: 'Olga Titular',
      ...columns,
    };
    const names = Object.keys(row);
    const [{ id }] = await sql(
      barrioA,
      `insert into authorizations (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      names.map((n) => row[n]),
    );
    const [credential] = await sql(barrioA, 'insert into credentials (community_id, authorization_id) values ($1, $2) returning id', [
      barrioA,
      id,
    ]);
    return {
      id,
      lotId: row.lot_id as string,
      guestName: row.guest_name as string,
      link: codes.linkToken({ credentialId: credential.id, communityId: barrioA }),
      qr: codes.qrText({ credentialId: credential.id, communityId: barrioA, expiresAt: null }),
    };
  };

  /** Lo que el invitado completa en su página, además del documento. */
  const guestDetails = { fullName: 'Invitado Completo', birthDate: '1990-05-17', phone: '11 5555-1234' };

  /** El QR de la invitación: si el invitado todavía no completó sus datos, los completa a pie. */
  const qrOf = async (token: string) => {
    let res = await publicGet(token).expect(200);
    if (res.body.qr === null && res.body.missing.length > 0) {
      const { fullName, ...rest } = guestDetails;
      res = await publicFill(token, {
        ...rest,
        ...(res.body.missing.includes('fullName') ? { fullName } : {}),
        ...(res.body.hasDocument ? {} : { documentNumber: dni() }),
        // Si quien invitó ya puso la patente, llega en ese auto.
        ...(res.body.plate ? { arrival: 'vehicle', vehicle: 'Auto de prueba' } : { arrival: 'foot' }),
      }).expect(200);
    }
    expect(res.body.qr).toEqual(expect.any(String));
    return res.body.qr as string;
  };

  const auditOf = async (action: string, entityId: string) =>
    sql<{ actor_user_id: string | null; detail: Record<string, unknown> }>(
      barrioA,
      'select actor_user_id, detail from audit_log where action = $1 and entity_id = $2',
      [action, entityId],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Invitaciones' });
    barrioB = await createCommunity(db);
    lot10 = await newLot(barrioA, '10');
    lot20 = await newLot(barrioA, '20');
    lotB = await newLot(barrioB, '10');

    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      strayOwner: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    await resident('ownerA', { lotId: lot10, kind: 'owner', fullName: 'Olga Titular' });
    await resident('cohabA', { lotId: lot10, kind: 'cohabitant', fullName: 'Carlos Conviviente' });
    await resident('tenantA', { lotId: lot20, kind: 'tenant', fullName: 'Tina Inquilina', validUntil: addDays(today, 200) });
    // Con la UF 20 alquilado, la propietaria no figura: quien vive ahí además de la inquilina es una conviviente.
    await resident('cohab20', { lotId: lot20, kind: 'cohabitant', fullName: 'Dora Conviviente' });
    await resident('exTenant', { lotId: lot20, kind: 'tenant', fullName: 'Ema Exinquilina', validUntil: addDays(today, -10) });
    await resident('ownerB', { barrio: barrioB, lotId: lotB, kind: 'owner', fullName: 'Vecina de Otro Barrio' });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);

    const gateA = await createGate(db, barrioA, 'Acceso principal');
    postA = (
      await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
        barrioA,
        gateA,
        'Puesto 1',
      ])
    )[0].id;
    const gateB = await createGate(db, barrioB, 'Acceso B');
    const [postB] = await sql(barrioB, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioB,
      gateB,
      'Puesto B',
    ]);
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: postA }).expect(201);
    await api().post(`${base()}/shifts`).set(as('supervisorA')).send({ guardPostId: postA }).expect(201);
    await api().post(`${base(barrioB)}/shifts`).set(as('guardB')).send({ guardPostId: postB.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('acceso de un residente al portal', () => {
    const grant = (who: string, body: Body, barrio = barrioA) =>
      api().post(`${base(barrio)}/members/residents`).set(as(who)).send(body);
    const newResident = async (kind = 'owner', extra: { email?: string } = {}, lotId?: string) => {
      const personId = await newPerson(barrioA, 'Vecino ' + unique('v'), extra);
      await link(barrioA, lotId ?? (await newLot(barrioA)), personId, kind, kind === 'tenant' ? addDays(today, 90) : null);
      return personId;
    };

    test('la administración le da acceso a un titular con su correo del padrón y queda listo para activar', async () => {
      const email = `${unique('titular')}@example.com`;
      const personId = await newResident('owner', { email });
      const res = await grant('adminA', { personId });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ userId: expect.any(String), email, roles: ['owner'], activated: false });

      const [person] = await sql<{ user_id: string }>(barrioA, 'select user_id from persons where id = $1', [personId]);
      expect(person.user_id).toBe(res.body.userId);
      const roles = await db.query('select role from role_assignments where user_id = $1 and community_id = $2', [
        res.body.userId,
        barrioA,
      ]);
      expect(roles.rows).toEqual([{ role: 'owner' }]);
      expect(await auditOf('member.portal_access', res.body.userId)).toEqual([
        { actor_user_id: users.adminA.id, detail: { personId, roles: ['owner'] } },
      ]);
    });

    test('con el enlace de activación el residente entra y ve su UF en el portal', async () => {
      const email = `${unique('vecina')}@example.com`;
      const lotId = await newLot(barrioA, 'P-77');
      const personId = await newResident('cohabitant', { email }, lotId);
      const granted = await grant('adminA', { personId }).expect(201);
      const activation = await api()
        .post(`${base()}/members/${granted.body.userId}/activation-link`)
        .set(as('adminA'))
        .expect(201);
      await api().post('/auth/activate').send({ token: activation.body.token, password: 'una clave bien larga' }).expect(200);
      const session = await api().post('/auth/login').send({ email, password: 'una clave bien larga' }).expect(200);

      const portal = await api().get(`${base()}/portal`).set({ Authorization: `Bearer ${session.body.accessToken}` });
      expect(portal.status).toBe(200);
      expect(portal.body).toEqual({
        person: { id: personId, fullName: expect.stringMatching(/^Vecino /) },
        lots: [{ lotId, code: 'P-77', block: null, kind: 'cohabitant', canAuthorizePermanent: false, canManageHousehold: false }],
        rules: expect.any(Object),
      });
    });

    test('la ficha de la UF dice quién puede tener portal y en qué estado está su cuenta', async () => {
      const lotId = await newLot(barrioA);
      const email = `${unique('ficha')}@example.com`;
      const ownerId = await newResident('owner', { email }, lotId);
      const employeeId = await newPerson(barrioA, 'Empleada ' + unique('e'));
      await link(barrioA, lotId, employeeId, 'employee');
      const residentsOf = async () => {
        const res = await api().get(`${base()}/lots/${lotId}`).set(as('adminA')).expect(200);
        return Object.fromEntries(
          (res.body.residents as { personId: string; email: string | null; portal: Body }[]).map((r) => [r.personId, r]),
        );
      };

      const before = await residentsOf();
      expect(before[ownerId]).toMatchObject({ email, portal: { eligible: true, state: 'none', userId: null } });
      expect(before[employeeId]).toMatchObject({ email: null, portal: { eligible: false, state: 'none', userId: null } });

      const granted = await grant('adminA', { personId: ownerId }).expect(201);
      expect((await residentsOf())[ownerId].portal).toEqual({ eligible: true, state: 'pending', userId: granted.body.userId });

      const activation = await api()
        .post(`${base()}/members/${granted.body.userId}/activation-link`)
        .set(as('adminA'))
        .expect(201);
      await api().post('/auth/activate').send({ token: activation.body.token, password: 'una clave bien larga' }).expect(200);
      expect((await residentsOf())[ownerId].portal).toEqual({ eligible: true, state: 'active', userId: granted.body.userId });
    });

    test('si la persona no tiene correo en el padrón, el que se indica queda guardado en su ficha', async () => {
      const personId = await newResident('owner');
      expect((await grant('adminA', { personId })).status).toBe(400);
      const email = `${unique('nuevo')}@example.com`;
      const res = await grant('adminA', { personId, email });
      expect(res.status).toBe(201);
      expect(res.body.email).toBe(email);
      const [person] = await sql<{ email: string }>(barrioA, 'select email from persons where id = $1', [personId]);
      expect(person.email).toBe(email);
    });

    test('quien es titular de una UF e inquilino de otro recibe los dos roles', async () => {
      const personId = await newResident('owner', { email: `${unique('doble')}@example.com` });
      await link(barrioA, await newLot(barrioA), personId, 'tenant', addDays(today, 30));
      const res = await grant('adminA', { personId });
      expect(res.status).toBe(201);
      expect(res.body.roles).toEqual(['owner', 'tenant']);
    });

    test.each([
      ['un empleado', 'employee', null],
      ['un inquilino con el alquiler vencido', 'tenant', addDays(today, -1)],
    ])('%s no recibe acceso al portal', async (_caso, kind, validUntil) => {
      const personId = await newPerson(barrioA, 'Sin Residencia ' + unique('n'), { email: `${unique('no')}@example.com` });
      await link(barrioA, lot20, personId, kind, validUntil);
      const res = await grant('adminA', { personId });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona no es residente vigente de ninguna UF.');
    });

    test('no se le da acceso dos veces a la misma persona', async () => {
      const personId = await newResident('owner', { email: `${unique('repetido')}@example.com` });
      await grant('adminA', { personId }).expect(201);
      const again = await grant('adminA', { personId });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa persona ya tiene acceso al portal.');
    });

    test('una cuenta no puede quedar unida a dos personas del mismo barrio', async () => {
      const email = `${unique('compartido')}@example.com`;
      await grant('adminA', { personId: await newResident('owner', { email }) }).expect(201);
      const other = await grant('adminA', { personId: await newResident('owner'), email });
      expect(other.status).toBe(409);
      expect(other.body.message).toBe('Ese correo ya es de otra persona del padrón de este barrio.');
    });

    test.each(['staffA', 'guardA', 'ownerA', 'adminB'])('%s no puede dar acceso al portal en el barrio', async (who) => {
      const personId = await newResident('owner', { email: `${unique('x')}@example.com` });
      expect((await grant(who, { personId })).status).toBe(403);
    });

    test('una persona de otro barrio no existe para la administración de este', async () => {
      const res = await grant('adminA', { personId: persons.ownerB, email: `${unique('otro')}@example.com` });
      expect(res.status).toBe(404);
    });
  });

  describe('qué ve cada residente en el portal', () => {
    const portal = (who: string, barrio = barrioA) => api().get(`${base(barrio)}/portal`).set(as(who));

    test('la titular ve su UF y puede crear autorizaciones permanentes', async () => {
      const res = await portal('ownerA');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        person: { id: persons.ownerA, fullName: 'Olga Titular' },
        lots: [{ lotId: lot10, code: '10', block: null, kind: 'owner', canAuthorizePermanent: true, canManageHousehold: true }],
        rules: expect.any(Object),
      });
    });

    test('el portal informa las reglas del barrio para armar el formulario de invitación', async () => {
      const res = await portal('cohabA');
      expect(res.body.rules).toEqual({
        today,
        maxDaysAhead: 90,
        maxRangeDays: 30,
        categories: {
          single: ['visit', 'delivery', 'service'],
          range: ['visit', 'provider'],
          permanent: ['visit', 'employee', 'provider'],
        },
      });
    });

    test('un conviviente ve su UF pero no puede crear permanentes', async () => {
      const res = await portal('cohabA');
      expect(res.body.lots).toEqual([{ lotId: lot10, code: '10', block: null, kind: 'cohabitant', canAuthorizePermanent: false, canManageHousehold: false }]);
    });

    test('un vínculo vencido deja de dar acceso a la UF', async () => {
      const res = await portal('exTenant');
      expect(res.status).toBe(200);
      expect(res.body.lots).toEqual([]);
    });

    test('una cuenta con rol de vecino pero sin ficha en el padrón no ve ninguna UF', async () => {
      const res = await portal('strayOwner');
      expect(res.body).toEqual({ person: null, lots: [], rules: expect.any(Object) });
    });

    test.each(['adminA', 'guardA'])('%s no tiene portal de propietario', async (who) => {
      expect((await portal(who)).status).toBe(403);
    });

    test('una vecina de otro barrio no entra al portal de este', async () => {
      expect((await portal('ownerB')).status).toBe(403);
    });
  });

  describe('crear una invitación', () => {
    test('la titular invita para hoy con solo el nombre y recibe el enlace para compartir', async () => {
      const res = await invite('ownerA', lot10, { kind: 'single', guestName: '  Marta Visita ', date: today });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        lotId: lot10,
        lotCode: '10',
        kind: 'single',
        category: 'visit',
        guestName: 'Marta Visita',
        guestDocument: null,
        plate: null,
        guestReady: false,
        companions: 0,
        notes: null,
        validFrom: today,
        validUntil: today,
        weekdays: null,
        timeFrom: null,
        timeUntil: null,
        stayMinutes: null,
        createdByName: 'Olga Titular',
        channel: 'portal',
        createdAt: expect.any(String),
        revokedAt: null,
        revokeReason: null,
        state: 'valid',
        uses: 0,
        lastEntryAt: null,
        insideSince: null,
        link: expect.stringMatching(/^[A-Za-z0-9_-]{40,64}$/),
        canRevoke: true,
      });
      expect(codes.readLinkToken(res.body.link)).toEqual({ communityId: barrioA, credentialId: expect.any(String) });
      expect(await auditOf('authorization.create', res.body.id)).toEqual([
        { actor_user_id: users.ownerA.id, detail: { lotId: lot10, kind: 'single' } },
      ]);
    });

    test('guarda el documento y la patente sin puntos, espacios ni guiones', async () => {
      const created = await invited(single({ guestDocument: '30.111.222', plate: 'ab 123 cd', companions: 2, notes: 'Trae torta' }));
      expect(created).toMatchObject({ guestDocument: '30111222', plate: 'AB123CD', companions: 2, notes: 'Trae torta' });
    });

    test.each(['cohabA', 'tenantA'])('%s también puede invitar a su UF', async (who) => {
      const res = await invite(who, who === 'tenantA' ? lot20 : lot10, single());
      expect(res.status).toBe(201);
    });

    test('una invitación para mañana todavía no vale', async () => {
      const created = await invited(single({ date: addDays(today, 2) }));
      expect(created.state).toBe('upcoming');
    });

    test.each([
      ['para ayer', { date: addDays(today, -1) }],
      ['para dentro de más de 90 días', { date: addDays(today, 91) }],
      ['sin nombre', { guestName: '   ' }],
      ['con un documento inválido', { guestDocument: '12' }],
      ['con una fecha mal escrita', { date: '10/03/2027' }],
      ['con una categoría que no existe', { category: 'vip' }],
      ['de un día para personal de la casa', { category: 'employee' }],
    ])('no se puede crear una invitación %s', async (_caso, extra) => {
      expect((await invite('ownerA', lot10, single(extra))).status).toBe(400);
    });

    test('una invitación por rango vale entre dos fechas y no tiene tope de ingresos', async () => {
      const res = await invite('ownerA', lot10, {
        kind: 'range',
        guestName: 'Abuela Nora',
        validFrom: today,
        validUntil: addDays(today, 6),
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ kind: 'range', validFrom: today, validUntil: addDays(today, 6), state: 'valid' });
    });

    test.each([
      ['termina antes de empezar', { validFrom: addDays(today, 3), validUntil: addDays(today, 2) }],
      ['dura más de 30 días', { validFrom: today, validUntil: addDays(today, 30) }],
      ['empieza en el pasado', { validFrom: addDays(today, -1), validUntil: addDays(today, 2) }],
      ['es para un delivery', { validFrom: today, validUntil: addDays(today, 2), category: 'delivery' }],
    ])('no se puede crear una invitación por rango que %s', async (_caso, extra) => {
      expect((await invite('ownerA', lot10, { kind: 'range', guestName: 'Rango', ...extra })).status).toBe(400);
    });

    test('el barrio puede fijar su propio máximo de días para un rango', async () => {
      const barrio = await createCommunity(db);
      await db.query("update communities set settings = '{\"maxInvitationDays\": 5}' where id = $1", [barrio]);
      const lotId = await newLot(barrio);
      users.ownerShort = await createUser(db, { role: 'owner', communityId: barrio });
      tokens.ownerShort = await login(app, users.ownerShort);
      await link(barrio, lotId, await newPerson(barrio, 'Titular Corta', { userId: users.ownerShort.id }), 'owner');
      const body = (days: number) => ({ kind: 'range', guestName: 'Rango', validFrom: today, validUntil: addDays(today, days - 1) });
      expect((await invite('ownerShort', lotId, body(5), barrio)).status).toBe(201);
      expect((await invite('ownerShort', lotId, body(6), barrio)).status).toBe(400);
    });

    test('la titular crea una autorización permanente con días y horario', async () => {
      const res = await invite('ownerA', lot10, {
        kind: 'permanent',
        guestName: 'Rosa Empleada',
        category: 'employee',
        guestDocument: dni(),
        weekdays: [5, 1, 3],
        timeFrom: '08:00',
        timeUntil: '16:30',
        validUntil: addDays(today, 365),
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        kind: 'permanent',
        category: 'employee',
        validFrom: today,
        validUntil: addDays(today, 365),
        weekdays: [1, 3, 5],
        timeFrom: '08:00',
        timeUntil: '16:30',
      });
    });

    test.each(['cohabA', 'tenantA'])('%s no puede crear una autorización permanente', async (who) => {
      const res = await invite(who, who === 'tenantA' ? lot20 : lot10, permanent());
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo el titular de la UF, o el familiar que habilite el propietario, crea autorizaciones permanentes.');
    });

    test.each([
      ['sin días', { weekdays: [] }],
      ['con un día que no existe', { weekdays: [0, 1] }],
      ['sin horario', { timeFrom: undefined }],
      ['con una hora mal escrita', { timeUntil: '25:00' }],
      ['para un delivery', { category: 'delivery' }],
      ['que termina antes de hoy', { validUntil: addDays(today, -1) }],
    ])('no se puede crear una permanente %s', async (_caso, extra) => {
      expect((await invite('ownerA', lot10, permanent(extra))).status).toBe(400);
    });

    test('un residente no puede invitar a una UF que no es el suyo', async () => {
      const res = await invite('ownerA', lot20, single());
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('No sos residente vigente de esa UF.');
    });

    test('con el vínculo vencido ya no se puede invitar', async () => {
      expect((await invite('exTenant', lot20, single())).status).toBe(403);
    });

    test.each(['adminA', 'staffA', 'guardA', 'supervisorA'])('%s no crea invitaciones', async (who) => {
      expect((await invite(who, lot10, single())).status).toBe(403);
    });

    test('una vecina de otro barrio no puede invitar a una UF de este', async () => {
      expect((await invite('ownerB', lot10, single())).status).toBe(403);
      expect((await invite('ownerA', lotB, single(), barrioB)).status).toBe(403);
    });
  });

  describe('delivery y servicio anunciados por horas', () => {
    test('se anuncian con la franja en que llegan y cuánto pueden quedarse', async () => {
      const created = await invited(
        single({ category: 'delivery', timeFrom: '00:00', timeUntil: '23:59', stayMinutes: 45 }),
      );
      expect(created).toMatchObject({
        kind: 'single',
        category: 'delivery',
        timeFrom: '00:00',
        timeUntil: '23:59',
        stayMinutes: 45,
        state: 'valid',
      });
      expect((await listOf('ownerA')).find((a) => a.id === created.id)).toMatchObject({ timeFrom: '00:00', stayMinutes: 45 });
      const [audit] = await auditOf('authorization.create', created.id);
      expect(audit.detail).toMatchObject({ timeFrom: '00:00', timeUntil: '23:59', stayMinutes: 45 });
    });

    test('al entrar, la permanencia máxima es la que se anunció', async () => {
      const created = await invited(
        single({ category: 'service', timeFrom: '00:00', timeUntil: '23:59', stayMinutes: 50, guestDocument: dni() }),
      );
      const res = await enterWith({ ...created, lotId: lot10 });
      expect(res.status).toBe(201);
      const [movement] = await sql<{ max_stay_minutes: number }>(
        barrioA,
        'select max_stay_minutes from movements where id = $1',
        [res.body.id],
      );
      expect(movement.max_stay_minutes).toBe(50);
      await leave('guardA', res.body.id).expect(201);
    });

    test('sin permanencia propia, rige la del barrio', async () => {
      const created = await invited(single({ category: 'delivery', guestDocument: dni() }));
      expect(created.stayMinutes).toBeNull();
      const res = await enterWith({ ...created, lotId: lot10 });
      expect(res.status).toBe(201);
      const [movement] = await sql<{ max_stay_minutes: number }>(
        barrioA,
        'select max_stay_minutes from movements where id = $1',
        [res.body.id],
      );
      expect(movement.max_stay_minutes).toBe(60);
      await leave('guardA', res.body.id).expect(201);
    });

    test.each([
      [{ category: 'visit', timeFrom: '14:00', timeUntil: '16:00' }, 'La franja horaria es para delivery y servicio.'],
      [{ category: 'visit', stayMinutes: 60 }, 'La permanencia propia es para delivery y servicio.'],
      [{ category: 'delivery', timeFrom: '14:00' }, 'Poné desde y hasta qué hora llega, o ninguna de las dos.'],
      [{ category: 'delivery', timeFrom: '14:00', timeUntil: '14:00' }, 'Desde y hasta no pueden ser la misma hora.'],
      [{ category: 'delivery', stayMinutes: 2 }, null],
      [{ category: 'delivery', stayMinutes: 721 }, null],
      [{ category: 'delivery', timeFrom: '00:00', timeUntil: '00:01' }, 'Esa franja ya pasó.'],
    ])('rechaza un anuncio mal armado: %j', async (change, message) => {
      const res = await invite('ownerA', lot10, single(change));
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });
  });

  describe('lista de autorizaciones de la UF', () => {
    test('trae las de la UF, la más nueva primero, y no las de otras UF', async () => {
      const first = await invited();
      const second = await invited();
      const foreign = await invited(single(), 'cohab20', lot20);
      const ids = (await listOf('ownerA')).map((a) => a.id);
      expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
      expect(ids).not.toContain(foreign.id);
    });

    test('el conviviente ve las de la titular pero solo puede anular las propias', async () => {
      const fromOwner = await invited();
      const fromCohabitant = await invited(single(), 'cohabA');
      const seenByCohabitant = await listOf('cohabA');
      expect(seenByCohabitant.find((a) => a.id === fromOwner.id)).toMatchObject({ canRevoke: false, createdByName: 'Olga Titular' });
      expect(seenByCohabitant.find((a) => a.id === fromCohabitant.id)).toMatchObject({ canRevoke: true });
      const seenByOwner = await listOf('ownerA');
      expect(seenByOwner.find((a) => a.id === fromCohabitant.id)).toMatchObject({
        canRevoke: true,
        createdByName: 'Carlos Conviviente',
      });
    });

    test.each(['cohab20', 'exTenant', 'guardA', 'adminA', 'ownerB'])('%s no ve las autorizaciones de la UF 10', async (who) => {
      expect((await api().get(`${base()}/lots/${lot10}/authorizations`).set(as(who))).status).toBe(403);
    });
  });

  describe('anular una invitación', () => {
    test('quien la creó la anula y deja de valer al instante', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const qr = await qrOf(created.link);
      const res = await revoke('ownerA', created.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: created.id, state: 'revoked', revokedAt: expect.any(String), canRevoke: false });
      expect(await auditOf('authorization.revoke', created.id)).toEqual([{ actor_user_id: users.ownerA.id, detail: {} }]);

      const page = await publicGet(created.link).expect(200);
      expect(page.body).toMatchObject({ state: 'revoked', qr: null });
      const scanned = await lookup('guardA', qr).expect(200);
      expect(scanned.body.authorizations).toMatchObject([{ authorizationId: created.id, state: 'revoked' }]);
      const attempt = await enterWith({ ...created, lotId: lot10 });
      expect(attempt.status).toBe(409);
      expect(attempt.body).toMatchObject({ code: 'authorization_invalid', reason: 'revoked' });
    });

    test('no se anula dos veces', async () => {
      const created = await invited();
      await revoke('ownerA', created.id).expect(200);
      const again = await revoke('ownerA', created.id);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa autorización ya estaba anulada.');
    });

    test('la titular anula la de su conviviente, pero no al revés', async () => {
      const fromOwner = await invited();
      const fromCohabitant = await invited(single(), 'cohabA');
      const denied = await revoke('cohabA', fromOwner.id);
      expect(denied.status).toBe(403);
      expect(denied.body.message).toBe('Solo puede anularla quien la creó o el titular de la UF.');
      expect((await revoke('ownerA', fromCohabitant.id)).status).toBe(200);
    });

    test.each(['cohab20', 'guardA', 'adminA'])('%s no puede anular una invitación de la UF 10', async (who) => {
      const created = await invited();
      expect((await revoke(who, created.id)).status).toBe(403);
    });

    test('desde otro barrio la invitación no existe', async () => {
      const created = await invited();
      expect((await revoke('ownerB', created.id, barrioB)).status).toBe(404);
    });
  });

  describe('cuando quien invitó deja de ser residente de la UF', () => {
    let lotId: string;
    let fromTenant: Awaited<ReturnType<typeof invited>>;
    let fromOwner: Awaited<ReturnType<typeof invited>>;
    let tenantQr: string;

    beforeAll(async () => {
      lotId = await newLot(barrioA);
      await resident('tenantGone', { lotId, kind: 'tenant', fullName: 'Ivo Inquilino', validUntil: addDays(today, 60) });
      await resident('cohabStays', { lotId, kind: 'cohabitant', fullName: 'Delia Conviviente' });
      for (const name of ['tenantGone', 'cohabStays']) tokens[name] = await login(app, users[name]);
      fromTenant = await invited(single({ guestDocument: dni() }), 'tenantGone', lotId);
      fromOwner = await invited(single({ guestDocument: dni() }), 'cohabStays', lotId);
      tenantQr = await qrOf(fromTenant.link);

      // La administración lo quita del lote: terminó el alquiler.
      const [tenantLink] = await sql(barrioA, 'select id from lot_links where lot_id = $1 and person_id = $2', [
        lotId,
        persons.tenantGone,
      ]);
      const removed = await api().delete(`${base()}/lots/${lotId}/residents/${tenantLink.id}`).set(as('adminA'));
      expect(removed.status).toBeLessThan(300);
    });

    test('el invitado ve su invitación anulada y sin código', async () => {
      const page = await publicGet(fromTenant.link).expect(200);
      expect(page.body).toMatchObject({ state: 'revoked', qr: null });
    });

    test('la guardia lee el QR y lo ve anulado, y no lo encuentra buscando por nombre', async () => {
      const scanned = await lookup('guardA', tenantQr).expect(200);
      expect(scanned.body.authorizations).toMatchObject([{ authorizationId: fromTenant.id, state: 'revoked' }]);
      const byName = await lookup('guardA', fromTenant.guestName).expect(200);
      expect(byName.body.authorizations).toEqual([]);
    });

    test('el ingreso con esa invitación se rechaza', async () => {
      const attempt = await enterWith({ ...fromTenant, lotId });
      expect(attempt.status).toBe(409);
      expect(attempt.body).toMatchObject({ code: 'authorization_invalid', reason: 'revoked' });
    });

    test('quien sigue en la UF la ve anulada en el portal', async () => {
      const seen = (await listOf('cohabStays', lotId)).find((a) => a.id === fromTenant.id);
      expect(seen).toMatchObject({ state: 'revoked', canRevoke: false });
    });

    test('las invitaciones de quien sigue viviendo en la UF no cambian', async () => {
      await qrOf(fromOwner.link);
      const page = await publicGet(fromOwner.link).expect(200);
      expect(page.body).toMatchObject({ state: 'valid', qr: expect.any(String) });
      expect((await enterWith({ ...fromOwner, lotId })).status).toBe(201);
    });

    test('un alquiler vencido por fecha tiene el mismo efecto, sin que nadie toque el padrón', async () => {
      const otherLot = await newLot(barrioA);
      await resident('tenantExpiring', { lotId: otherLot, kind: 'tenant', fullName: 'Vera Vencida', validUntil: addDays(today, 5) });
      tokens.tenantExpiring = await login(app, users.tenantExpiring);
      const created = await invited(single({ guestDocument: dni() }), 'tenantExpiring', otherLot);
      await sql(barrioA, 'update lot_links set valid_until = $1 where lot_id = $2 and person_id = $3', [
        addDays(today, -1),
        otherLot,
        persons.tenantExpiring,
      ]);
      const attempt = await enterWith({ ...created, lotId: otherLot });
      expect(attempt.status).toBe(409);
      expect(attempt.body).toMatchObject({ code: 'authorization_invalid', reason: 'revoked' });
    });
  });

  describe('página del invitado', () => {
    test('se abre sin cuenta y muestra de quién es la invitación, sin el QR hasta tener todos los datos', async () => {
      const created = await invited(single({ guestName: 'Pablo Invitado', companions: 1 }));
      const res = await publicGet(created.link);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        communityName: 'Barrio de las Invitaciones',
        communityAddress: null,
        guardPhone: null,
        lotCode: '10',
        hostName: 'Olga Titular',
        kind: 'single',
        category: 'visit',
        guestName: 'Pablo Invitado',
        hasDocument: false,
        documentHint: null,
        missing: ['documentNumber', 'birthDate', 'phone', 'arrival'],
        arrival: null,
        plate: null,
        vehicle: null,
        companions: 1,
        validFrom: today,
        validUntil: today,
        weekdays: null,
        timeFrom: null,
        timeUntil: null,
        state: 'valid',
        qr: null,
      });
    });

    test('el invitado completa todos sus datos y recibe el QR; la guardia los ve sin volver a pedirlos', async () => {
      const created = await invited(single({ guestName: 'Iván' }));
      expect((await publicGet(created.link)).body.missing).toEqual(['fullName', 'documentNumber', 'birthDate', 'phone', 'arrival']);
      expect((await listOf('ownerA')).find((a) => a.id === created.id)).toMatchObject({ guestReady: false });
      const res = await publicFill(created.link, {
        ...guestDetails,
        fullName: '  Iván   Invitado ',
        documentNumber: '28.765.432',
        arrival: 'vehicle',
        plate: 'ac 321 bd',
        vehicle: 'Fiat Cronos gris',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        guestName: 'Iván Invitado',
        hasDocument: true,
        documentHint: '432',
        missing: [],
        arrival: 'vehicle',
        plate: 'AC321BD',
        vehicle: 'Fiat Cronos gris',
        qr: expect.any(String),
      });
      // La página es pública: no devuelve el documento, la fecha de nacimiento ni el teléfono.
      const page = JSON.stringify(res.body);
      for (const secret of ['28765432', '1990-05-17', '11 5555-1234']) expect(page).not.toContain(secret);
      const read = codes.readQr(res.body.qr);
      expect(read).toMatchObject(codes.readLinkToken(created.link) as object);
      // Una invitación de un día con 3 horas de margen vence a las 3 de la mañana siguiente.
      expect(read?.expiresAt).toEqual(new Date(`${addDays(today, 1)}T03:00:00-03:00`));
      expect((await listOf('ownerA')).find((a) => a.id === created.id)).toMatchObject({
        guestName: 'Iván Invitado',
        guestDocument: '28765432',
        plate: 'AC321BD',
        guestReady: true,
      });
      const found = await lookup('guardA', res.body.qr).expect(200);
      expect(found.body.authorizations[0]).toMatchObject({
        guestName: 'Iván Invitado',
        guestDocument: '28765432',
        guestBirthDate: '1990-05-17',
        guestPhone: '11 5555-1234',
        arrival: 'vehicle',
        plate: 'AC321BD',
        vehicle: 'Fiat Cronos gris',
      });
      expect(await auditOf('authorization.guest_update', created.id)).toEqual([
        {
          actor_user_id: null,
          detail: { fields: ['fullName', 'documentNumber', 'birthDate', 'phone', 'arrival', 'plate', 'vehicle'] },
        },
      ]);
    });

    test('a pie no pide patente ni vehículo', async () => {
      const created = await invited();
      const res = await publicFill(created.link, { ...guestDetails, documentNumber: dni(), arrival: 'foot' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ missing: [], arrival: 'foot', plate: null, vehicle: null, qr: expect.any(String) });
    });

    test.each([
      ['sin documento', { documentNumber: undefined }, 'documento'],
      ['sin fecha de nacimiento', { birthDate: undefined }, 'fecha de nacimiento'],
      ['sin teléfono', { phone: undefined }, 'teléfono'],
      ['sin decir cómo llega', { arrival: undefined }, 'cómo llegás'],
      ['en auto sin patente', { arrival: 'vehicle', vehicle: 'Gol blanco' }, 'patente'],
      ['en auto sin marca ni color', { arrival: 'vehicle', plate: 'AB123CD' }, 'marca, modelo y color'],
    ])('no entrega el código %s: todos los datos son obligatorios', async (_caso, change, falta) => {
      const created = await invited();
      const body = { ...guestDetails, documentNumber: dni(), arrival: 'foot', ...change };
      const res = await publicFill(created.link, body);
      expect(res.status).toBe(400);
      expect(res.body.message).toContain(falta);
      expect((await publicGet(created.link)).body).toMatchObject({ hasDocument: false, qr: null });
    });

    test('el nombre completo lleva nombre y apellido', async () => {
      const created = await invited(single({ guestName: 'Iván' }));
      const { fullName: _sinNombre, ...rest } = guestDetails;
      const res = await publicFill(created.link, { ...rest, documentNumber: dni(), arrival: 'foot' });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('nombre y apellido');
      expect((await publicFill(created.link, { ...guestDetails, fullName: 'Iván', documentNumber: dni(), arrival: 'foot' })).status).toBe(400);
    });

    test.each([
      ['una fecha de nacimiento futura', { birthDate: addDays(today, 1) }, 'fecha de nacimiento'],
      ['una fecha de nacimiento imposible', { birthDate: '1890-01-01' }, 'fecha de nacimiento'],
      ['una fecha mal escrita', { birthDate: '17/05/1990' }, 'fecha de nacimiento'],
      ['un teléfono sin números suficientes', { phone: '1234' }, 'teléfono'],
      ['un documento inválido', { documentNumber: 'x' }, 'documento'],
      ['una patente inválida', { arrival: 'vehicle', plate: '!', vehicle: 'Gol' }, 'patente'],
    ])('rechaza %s con un mensaje claro', async (_caso, change, palabra) => {
      const created = await invited();
      const res = await publicFill(created.link, { ...guestDetails, documentNumber: dni(), arrival: 'foot', ...change });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain(palabra);
    });

    test('si quien invitó ya cargó el documento, el invitado completa el resto y no lo vuelve a escribir', async () => {
      const created = await invited(single({ guestDocument: '31222333' }));
      const page = await publicGet(created.link);
      expect(page.body).toMatchObject({ hasDocument: true, documentHint: '333', qr: null });
      expect(page.body.missing).toEqual(['birthDate', 'phone', 'arrival']);
      const res = await publicFill(created.link, { ...guestDetails, arrival: 'foot' });
      expect(res.body).toMatchObject({ missing: [], qr: expect.any(String) });
    });

    test('con los datos completos no se cambian; cómo llega y la patente sí', async () => {
      const created = await invited();
      await publicFill(created.link, { ...guestDetails, documentNumber: dni(), arrival: 'foot' }).expect(200);
      const again = await publicFill(created.link, { documentNumber: dni() });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('El documento ya está cargado. Si está mal, pedile a quien te invitó una invitación nueva.');
      const phone = await publicFill(created.link, { phone: '11 4444-0000' });
      expect(phone.status).toBe(409);
      expect(phone.body.message).toBe('Tus datos ya están cargados. Si algo está mal, pedile a quien te invitó una invitación nueva.');
      const inCar = await publicFill(created.link, { arrival: 'vehicle', plate: 'AA111AA', vehicle: 'Gol blanco' });
      expect(inCar.body).toMatchObject({ arrival: 'vehicle', plate: 'AA111AA', vehicle: 'Gol blanco', qr: expect.any(String) });
      const changed = await publicFill(created.link, { arrival: 'vehicle', plate: 'BB222BB' });
      expect(changed.body).toMatchObject({ plate: 'BB222BB', vehicle: 'Gol blanco' });
      const walking = await publicFill(created.link, { arrival: 'foot' });
      expect(walking.body).toMatchObject({ arrival: 'foot', plate: null, vehicle: null, qr: expect.any(String) });
    });

    test.each([
      ['nada para completar', {}],
      ['un dato que no le corresponde', { guestName: 'Otro Nombre' }],
      ['una forma de llegar que no existe', { arrival: 'helicóptero' }],
    ])('el invitado no puede mandar %s', async (_caso, body) => {
      const created = await invited();
      expect((await publicFill(created.link, body)).status).toBe(400);
    });

    test('una invitación anulada ya no se puede completar', async () => {
      const created = await invited();
      await revoke('ownerA', created.id).expect(200);
      const res = await publicFill(created.link, { documentNumber: dni() });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esta invitación ya no está vigente.');
    });

    test.each([['enlace-inventado'], ['a'.repeat(59)], ['%2e%2e']])('el enlace %p no existe', async (token) => {
      const res = await publicGet(token);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('La invitación no existe.');
      expect((await publicFill(token, { documentNumber: dni() })).status).toBe(404);
    });

    test('un enlace armado con el identificador de la credencial pero sin la firma no existe', async () => {
      const created = await invited();
      const ref = codes.readLinkToken(created.link) as { credentialId: string; communityId: string };
      const forged = new CredentialCodes('otro-secreto-distinto-de-mas-de-32-caracteres').linkToken(ref);
      expect((await publicGet(forged)).status).toBe(404);
    });

    test('una permanente muestra sus días y horario', async () => {
      const created = await invited(permanent({ weekdays: [1, 2, 3, 4, 5], timeFrom: '08:00', timeUntil: '17:00', guestDocument: dni() }));
      const res = await publicGet(created.link).expect(200);
      expect(res.body).toMatchObject({ kind: 'permanent', weekdays: [1, 2, 3, 4, 5], timeFrom: '08:00', timeUntil: '17:00' });
      expect(codes.readQr(await qrOf(created.link))?.expiresAt).toBeNull();
    });
  });

  describe('la guardia busca una autorización', () => {
    test('con la lectura del QR aparece la invitación con todos sus datos', async () => {
      const document = dni();
      const created = await invited(single({ guestName: 'Lucía Del QR', guestDocument: document, plate: 'QR123QR', companions: 2 }));
      const res = await lookup('guardA', await qrOf(created.link));
      expect(res.status).toBe(200);
      expect(res.body.qr).toBe('ok');
      expect(res.body.authorizations).toEqual([
        {
          authorizationId: created.id,
          lotId: lot10,
          lotCode: '10',
          kind: 'single',
          category: 'visit',
          guestName: 'Lucía Del QR',
          guestDocument: document,
          guestBirthDate: '1990-05-17',
          guestPhone: '11 5555-1234',
          arrival: 'vehicle',
          plate: 'QR123QR',
          vehicle: 'Auto de prueba',
          companions: 2,
          notes: null,
          validFrom: today,
          validUntil: today,
          weekdays: null,
          timeFrom: null,
          timeUntil: null,
          stayMinutes: null,
          invitedBy: 'Olga Titular',
          channel: 'portal',
          companionOf: null,
          state: 'valid',
          inside: null,
        },
      ]);
      expect(res.body.persons).toEqual([]);
    });

    test('el código de otro barrio se reconoce como tal y no muestra nada', async () => {
      const foreign = await invite('ownerB', lotB, single({ guestDocument: dni() }), barrioB).expect(201);
      const qr = await qrOf(foreign.body.link);
      const res = await lookup('guardA', qr).expect(200);
      expect(res.body.qr).toBe('other_community');
      expect(res.body.authorizations).toEqual([]);
    });

    test('un código con forma de QR pero sin firma válida se informa como inválido', async () => {
      const forged = new CredentialCodes('otro-secreto-distinto-de-mas-de-32-caracteres').qrText({
        credentialId: '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b',
        communityId: barrioA,
        expiresAt: null,
      });
      const res = await lookup('guardA', forged).expect(200);
      expect(res.body.qr).toBe('invalid');
      expect(res.body.authorizations).toEqual([]);
    });

    test('una búsqueda que no es un QR no informa nada sobre códigos', async () => {
      expect((await lookup('guardA', 'Olga').expect(200)).body.qr).toBeNull();
    });

    test('por nombre aparece la invitación vigente, sin importar acentos ni mayúsculas', async () => {
      const name = 'Ramón Ñandú ' + unique('n');
      const created = await invited(single({ guestName: name }));
      const res = await lookup('guardA', name.replace('Ramón Ñandú', 'ramon nandu')).expect(200);
      expect(res.body.authorizations.map((a: Body) => a.authorizationId)).toEqual([created.id]);
    });

    test('por documento y por patente también aparece', async () => {
      const document = dni();
      const plate = 'ZX' + String(100 + (Date.now() % 900)) + 'ZX';
      const created = await invited(single({ guestDocument: document, plate }));
      for (const query of [document, plate]) {
        const res = await lookup('guardA', query).expect(200);
        expect(res.body.authorizations.map((a: Body) => a.authorizationId)).toEqual([created.id]);
      }
    });

    test('al buscar una UF aparecen sus invitaciones vigentes', async () => {
      const lotId = await newLot(barrioA, 'INV-9');
      await resident('ownerInv9', { lotId, kind: 'owner', fullName: 'Titular Inv Nueve' });
      tokens.ownerInv9 = await login(app, users.ownerInv9);
      const created = await invited(single(), 'ownerInv9', lotId);
      const res = await lookup('guardA', 'inv-9').expect(200);
      expect(res.body.authorizations.map((a: Body) => a.authorizationId)).toEqual([created.id]);
    });

    test('no aparecen las que todavía no rigen, las vencidas, las usadas ni las anuladas', async () => {
      const name = 'Fantasma ' + unique('f');
      await invited(single({ guestName: name, date: addDays(today, 2) }));
      await stored({ guest_name: name, valid_from: addDays(today, -5), valid_until: addDays(today, -5) });
      const revoked = await invited(single({ guestName: name }));
      await revoke('ownerA', revoked.id).expect(200);
      const used = await invited(single({ guestName: name }));
      const entry = await enterWith({ ...used, lotId: lot10 }).expect(201);
      await leave('guardA', entry.body.id).expect(201);
      const res = await lookup('guardA', name).expect(200);
      expect(res.body.authorizations).toEqual([]);
    });

    test('una permanente fuera de sus días aparece avisando que está fuera de horario', async () => {
      const otherDay = ((weekdayToday + 2) % 7) + 1;
      const created = await invited(permanent({ weekdays: [otherDay], timeFrom: '08:00', timeUntil: '17:00' }));
      const res = await lookup('guardA', created.guestName).expect(200);
      expect(res.body.authorizations).toMatchObject([{ authorizationId: created.id, state: 'out_of_schedule', weekdays: [otherDay] }]);
    });

    test('con la lectura del DNI aparece la invitación que tiene ese documento', async () => {
      const document = dni();
      const created = await invited(single({ guestName: 'Gómez Ana', guestDocument: document }));
      const scan = `00123456789@GOMEZ@ANA MARIA@F@${document}@B@10/05/1980@01/02/2020@200`;
      const res = await lookup('guardA', scan).expect(200);
      expect(res.body.authorizations.map((a: Body) => a.authorizationId)).toEqual([created.id]);
    });

    test('con la lectura del DNI aparece la invitación sin documento cuyo nombre coincide', async () => {
      const surname = 'Zubizarreta' + String(Date.now()).slice(-5).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
      const created = await invited(single({ guestName: `Iñaki ${surname}` }));
      const other = await invited(single({ guestName: `Iñaki ${surname}`, guestDocument: dni() }));
      const scan = `00123456789@${surname.toUpperCase()}@INAKI MARTIN@M@${dni()}@B@10/05/1980@01/02/2020@200`;
      const res = await lookup('guardA', scan).expect(200);
      const ids = res.body.authorizations.map((a: Body) => a.authorizationId);
      expect(ids).toContain(created.id);
      // La que declara otro documento no es de esta persona.
      expect(ids).not.toContain(other.id);
    });

    test('la guardia de otro barrio no encuentra las invitaciones de este', async () => {
      const name = 'Solo De A ' + unique('a');
      const created = await invited(single({ guestName: name, guestDocument: dni() }));
      expect((await lookup('guardB', name, barrioB).expect(200)).body.authorizations).toEqual([]);
      const scanned = await lookup('guardB', await qrOf(created.link), barrioB).expect(200);
      expect(scanned.body).toMatchObject({ qr: 'other_community', authorizations: [] });
    });
  });

  describe('ingreso con una autorización', () => {
    test('el guardia registra el ingreso en un paso, sin consultar a la UF', async () => {
      const document = dni();
      const created = await invited(single({ guestDocument: document, plate: 'IN123GR', companions: 1 }));
      const res = await enterWith({ ...created, lotId: lot10 }, { method: 'qr', plate: 'IN123GR', companions: 1 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        direction: 'entry',
        category: 'visit',
        method: 'qr',
        basis: 'authorization',
        authorizationId: created.id,
        invitedBy: 'Olga Titular',
        approvedBy: null,
        fullName: created.guestName,
        documentNumber: document,
        lotCode: '10',
        plate: 'IN123GR',
        companions: 1,
        reviewFlags: [],
      });
      expect(await auditOf('movement.entry', res.body.id)).toEqual([
        {
          actor_user_id: users.guardA.id,
          detail: { lotId: lot10, category: 'visit', basis: 'authorization', authorizationId: created.id },
        },
      ]);
    });

    test('una invitación de un día sirve para un solo ingreso: la segunda lectura del QR ya no vale', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const qr = await qrOf(created.link);
      const first = await enterWith({ ...created, lotId: lot10 }).expect(201);
      await leave('guardA', first.body.id).expect(201);

      const second = await enterWith({ ...created, lotId: lot10 });
      expect(second.status).toBe(409);
      expect(second.body).toEqual({
        code: 'authorization_invalid',
        reason: 'used',
        message: 'Esa invitación ya se usó: valía para un solo ingreso.',
      });
      const scanned = await lookup('guardA', qr).expect(200);
      expect(scanned.body.authorizations).toMatchObject([{ authorizationId: created.id, state: 'used' }]);
      expect((await publicGet(created.link)).body).toMatchObject({ state: 'used', qr: null });
    });

    test('dos puestos que leen el mismo QR a la vez registran un solo ingreso', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const results = await Promise.all([
        enterWith({ ...created, lotId: lot10 }, {}, 'guardA'),
        enterWith({ ...created, lotId: lot10 }, {}, 'supervisorA'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    test('si el supervisor anula el ingreso por error, la invitación vuelve a valer', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const entry = await enterWith({ ...created, lotId: lot10 }).expect(201);
      await api()
        .post(`${base()}/movements/${entry.body.id}/corrections`)
        .set(as('supervisorA'))
        .send({ reason: 'Se registró a la persona equivocada', void: true })
        .expect(201);
      expect((await enterWith({ ...created, lotId: lot10 })).status).toBe(201);
    });

    test('una corrección conserva la invitación y las marcas del ingreso', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const entry = await enterWith({ ...created, lotId: lot10 }, { visitor: { fullName: created.guestName, documentNumber: dni() } }).expect(201);
      const corrected = await api()
        .post(`${base()}/movements/${entry.body.id}/corrections`)
        .set(as('supervisorA'))
        .send({ reason: 'Faltaba la patente', changes: { plate: 'CO111RR' } })
        .expect(201);
      expect(corrected.body).toMatchObject({
        basis: 'authorization',
        authorizationId: created.id,
        invitedBy: 'Olga Titular',
        reviewFlags: ['document_mismatch'],
        plate: 'CO111RR',
      });
    });

    test('una invitación por rango admite entrar más de una vez', async () => {
      const created = await invited({ kind: 'range', guestName: 'Abuelo ' + unique('r'), validFrom: today, validUntil: addDays(today, 3), guestDocument: dni() });
      const first = await enterWith({ ...created, lotId: lot10 }).expect(201);
      await leave('guardA', first.body.id).expect(201);
      expect((await enterWith({ ...created, lotId: lot10 })).status).toBe(201);
    });

    test('si figura adentro, avisa antes de registrar otro ingreso con la misma autorización', async () => {
      const created = await invited({ kind: 'range', guestName: 'Tía ' + unique('r'), validFrom: today, validUntil: addDays(today, 3), guestDocument: dni() });
      await enterWith({ ...created, lotId: lot10 }).expect(201);
      const again = await enterWith({ ...created, lotId: lot10 });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('already_inside');
    });

    test.each([
      ['todavía no rige', { valid_from: addDays(today, 2), valid_until: addDays(today, 2) }, 'upcoming', 'Esa invitación todavía no está vigente.'],
      ['ya venció', { valid_from: addDays(today, -5), valid_until: addDays(today, -5) }, 'expired', 'Esa invitación está vencida.'],
    ])('con una invitación que %s no se puede entrar', async (_caso, columns, reason, message) => {
      const authorization = await stored(columns);
      const res = await enterWith(authorization);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'authorization_invalid', reason, message });
    });

    test('con una permanente fuera de sus días no se puede entrar por la autorización', async () => {
      const otherDay = ((weekdayToday + 2) % 7) + 1;
      const created = await invited(permanent({ weekdays: [otherDay], timeFrom: '08:00', timeUntil: '17:00' }));
      const res = await enterWith({ ...created, lotId: lot10 });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        code: 'authorization_invalid',
        reason: 'out_of_schedule',
        message: 'Esa autorización no vale en este día y horario.',
      });
    });

    test('una permanente en horario deja entrar todas las veces, con la categoría que eligió el titular', async () => {
      const created = await invited(permanent({ guestDocument: dni() }));
      for (let i = 0; i < 2; i += 1) {
        const entry = await enterWith({ ...created, lotId: lot10 });
        expect(entry.status).toBe(201);
        expect(entry.body).toMatchObject({ category: 'employee', basis: 'authorization', maxStayMinutes: null });
        await leave('guardA', entry.body.id).expect(201);
      }
    });

    test('un delivery invitado entra con su permanencia máxima', async () => {
      const created = await invited(single({ category: 'delivery' }));
      const res = await enterWith({ ...created, lotId: lot10 }).expect(201);
      expect(res.body).toMatchObject({ category: 'delivery', maxStayMinutes: 60 });
    });

    test('si el documento no coincide con el de la invitación, el ingreso sigue y queda marcado', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const res = await enterWith({ ...created, lotId: lot10 }, { visitor: { fullName: created.guestName, documentNumber: dni() } });
      expect(res.status).toBe(201);
      expect(res.body.reviewFlags).toEqual(['document_mismatch']);
    });

    test('si la patente no coincide con la de la invitación, queda marcado', async () => {
      const created = await invited(single({ plate: 'PA111TE' }));
      const res = await enterWith({ ...created, lotId: lot10 }, { plate: 'OT222RA' });
      expect(res.body.reviewFlags).toEqual(['plate_mismatch']);
    });

    test('llegar a pie o sin documento declarado no marca nada', async () => {
      const withPlate = await invited(single({ plate: 'PA333TE' }));
      expect((await enterWith({ ...withPlate, lotId: lot10 })).body.reviewFlags).toEqual([]);
      const withoutDocument = await invited();
      const res = await enterWith({ ...withoutDocument, lotId: lot10 }, { visitor: { fullName: withoutDocument.guestName, documentNumber: dni() } });
      expect(res.body.reviewFlags).toEqual([]);
    });

    test('un rechazo anterior de la UF no frena a quien después fue invitado', async () => {
      const name = 'Reconciliado ' + unique('r');
      await api()
        .post(`${base()}/rejections`)
        .set(as('guardA'))
        .send({ visitor: { fullName: name }, lotId: lot10, answeredByPersonId: persons.cohabA })
        .expect(201);
      const created = await invited(single({ guestName: name }));
      expect((await enterWith({ ...created, lotId: lot10 })).status).toBe(201);
    });

    test('la autorización vale solo para su UF', async () => {
      const created = await invited();
      const res = await enterWith({ ...created, lotId: lot20 });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Esa autorización es para otra UF.');
    });

    test('una autorización de otro barrio o que no existe responde 404', async () => {
      const foreign = await invite('ownerB', lotB, single(), barrioB).expect(201);
      const res = await enterWith({ ...foreign.body, lotId: lot10 });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('La autorización no existe en este barrio');
      const missing = await enterWith({ id: '00000000-0000-4000-8000-000000000000', lotId: lot10, guestName: 'Nadie' });
      expect(missing.status).toBe(404);
    });

    test('leer el QR de quien está adentro lo muestra para registrar la salida', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const qr = await qrOf(created.link);
      const entry = await enterWith({ ...created, lotId: lot10 }).expect(201);
      const res = await lookup('guardA', qr).expect(200);
      expect(res.body.authorizations).toMatchObject([
        { authorizationId: created.id, state: 'used', inside: { entryId: entry.body.id, since: expect.any(String) } },
      ]);
      expect(res.body.inside).toMatchObject([{ entryId: entry.body.id, fullName: created.guestName, lotCode: '10' }]);
    });

    test('el portal muestra que el invitado entró y que sigue adentro', async () => {
      const created = await invited(single({ guestDocument: dni() }));
      const entry = await enterWith({ ...created, lotId: lot10 }).expect(201);
      const during = (await listOf('ownerA')).find((a) => a.id === created.id);
      expect(during).toMatchObject({ state: 'used', uses: 1, lastEntryAt: expect.any(String), insideSince: expect.any(String) });
      await leave('guardA', entry.body.id).expect(201);
      const after = (await listOf('ownerA')).find((a) => a.id === created.id);
      expect(after).toMatchObject({ state: 'used', uses: 1, insideSince: null });
    });
  });

  describe('movimientos de la UF para el residente', () => {
    const history = (who: string, lotId: string, barrio = barrioA) =>
      api().get(`${base(barrio)}/lots/${lotId}/movements`).set(as(who));

    test('el residente ve los ingresos y egresos de su UF, lo más nuevo primero y sin documentos', async () => {
      const lotId = await newLot(barrioA, 'H-1');
      await resident('ownerH1', { lotId, kind: 'owner', fullName: 'Hilda Historial' });
      tokens.ownerH1 = await login(app, users.ownerH1);
      const document = dni();
      const created = await invited(single({ guestName: 'Visita Del Historial', guestDocument: document, plate: 'HI111ST' }), 'ownerH1', lotId);
      const entry = await enterWith({ ...created, lotId }, { plate: 'HI111ST', companions: 2 }).expect(201);
      const exit = await leave('guardA', entry.body.id).expect(201);
      const phoned = await enter('guardA', {
        visitor: { fullName: 'Visita Por Teléfono', documentNumber: dni() },
        lotId,
        approval: { answeredByPersonId: persons.ownerH1 },
      }).expect(201);

      const res = await history('ownerH1', lotId);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        {
          id: phoned.body.id,
          direction: 'entry',
          occurredAt: expect.any(String),
          category: 'visit',
          fullName: 'Visita Por Teléfono',
          plate: null,
          companions: 0,
          gateName: 'Acceso principal',
          basis: 'consultation',
          authorizedBy: 'Hilda Historial',
          approvalChannel: 'phone',
        },
        {
          id: exit.body.id,
          direction: 'exit',
          occurredAt: expect.any(String),
          category: 'visit',
          fullName: 'Visita Del Historial',
          plate: 'HI111ST',
          companions: 2,
          gateName: 'Acceso principal',
          basis: null,
          authorizedBy: null,
          approvalChannel: null,
        },
        {
          id: entry.body.id,
          direction: 'entry',
          occurredAt: expect.any(String),
          category: 'visit',
          fullName: 'Visita Del Historial',
          plate: 'HI111ST',
          companions: 2,
          gateName: 'Acceso principal',
          basis: 'authorization',
          authorizedBy: 'Hilda Historial',
          approvalChannel: null,
        },
      ]);
      expect(JSON.stringify(res.body)).not.toContain(document);
    });

    test('un movimiento anulado no aparece y uno corregido se ve con el dato corregido', async () => {
      const lotId = await newLot(barrioA, 'H-2');
      await resident('ownerH2', { lotId, kind: 'owner', fullName: 'Hugo Historial' });
      tokens.ownerH2 = await login(app, users.ownerH2);
      const correct = (movementId: string, body: Body) =>
        api().post(`${base()}/movements/${movementId}/corrections`).set(as('supervisorA')).send(body).expect(201);
      const voided = await enterWith({ ...(await invited(single(), 'ownerH2', lotId)), lotId }).expect(201);
      await correct(voided.body.id, { reason: 'Se cargó por error', void: true });
      const renamed = await enterWith({ ...(await invited(single(), 'ownerH2', lotId)), lotId }).expect(201);
      await correct(renamed.body.id, { reason: 'Nombre mal escrito', changes: { fullName: 'Nombre Corregido' } });

      const res = await history('ownerH2', lotId).expect(200);
      expect(res.body.map((m: Body) => m.fullName)).toEqual(['Nombre Corregido']);
    });

    test.each(['cohab20', 'exTenant', 'guardA', 'adminA', 'ownerB'])('%s no ve los movimientos de la UF 10', async (who) => {
      expect((await history(who, lot10)).status).toBe(403);
    });
  });
});
