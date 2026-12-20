import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createTestApp,
  createUser,
  login,
  unique,
} from './helpers';

/**
 * Tablero del puesto: la guardia ve a quién se espera hoy, carga la invitación de un día cuando un
 * vecino avisa por teléfono que viene alguien, y anota si la visita llega a pie o en vehículo (con
 * marca y color) y si es un proveedor.
 */
describe('tablero del puesto', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let postA: string;
  let postB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();
  /** Día de la semana de hoy en Argentina: 1 es lunes y 7 es domingo. */
  const todayWeekday = ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

  type Row = Record<string, unknown> & { id: string };
  type Expected = Record<string, unknown> & { authorizationId: string };
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(33_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async (barrio = barrioA, code = unique('T')) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const newPerson = async (barrio: string, fullName: string, userId: string | null = null) =>
    (
      await sql(barrio, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
        barrio,
        fullName,
        userId,
      ])
    )[0].id;
  const link = (barrio: string, lotId: string, personId: string, kind: string, validUntil: string | null = null) =>
    sql(
      barrio,
      'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)',
      [barrio, lotId, personId, kind, validUntil],
    );
  /**
   * UF nueva con un titular vigente: cada prueba usa la suya y no se pisan. Con `portal`, el titular
   * es la persona de la cuenta de vecino de la prueba, que usa el portal.
   */
  const freshLot = async (portal = false) => {
    const lotId = await newLot();
    const ownerId = portal ? portalPerson : await newPerson(barrioA, 'Titular ' + unique('t'));
    await link(barrioA, lotId, ownerId, 'owner');
    return { lotId, ownerId };
  };
  let portalPerson: string;

  /** Invitación cargada directo en la base, como si la hubiera hecho el vecino desde el portal. */
  const invitation = async (
    lotId: string,
    personId: string,
    guestName: string,
    shape: Partial<{
      kind: 'single' | 'range' | 'permanent';
      validFrom: string;
      validUntil: string | null;
      weekdays: number[] | null;
      revoked: boolean;
      companions: number;
    }> = {},
  ) => {
    const kind = shape.kind ?? 'single';
    const validFrom = shape.validFrom ?? today;
    const validUntil = shape.validUntil === undefined ? (kind === 'permanent' ? null : validFrom) : shape.validUntil;
    const [row] = await sql(
      barrioA,
      `insert into authorizations (community_id, lot_id, kind, category, guest_name, valid_from, valid_until, weekdays,
                                   time_from, time_until, max_uses, created_by_user_id, created_by_person_id,
                                   created_by_name, revoked_at, revoked_by_user_id, companions)
       values ($1, $2, $3, 'visit', $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Titular del portal',
               case when $13 then now() end, case when $13 then $11::uuid end, $14)
       returning id`,
      [
        barrioA,
        lotId,
        kind,
        guestName,
        validFrom,
        validUntil,
        kind === 'permanent' ? (shape.weekdays ?? [todayWeekday]) : null,
        kind === 'permanent' ? '00:00' : null,
        kind === 'permanent' ? '23:59' : null,
        kind === 'single' ? 1 : null,
        users.ownerA.id,
        personId,
        shape.revoked ?? false,
        shape.companions ?? 0,
      ],
    );
    return row.id;
  };

  const phoneInvite = (who: string, body: Record<string, unknown>, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/guard/phone-invitations`)
      .set(as(who))
      .send(body);
  const companionInvite = (who: string, body: Record<string, unknown>, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/guard/companion-invitations`)
      .set(as(who))
      .send(body);
  const expected = (who: string, query = '', barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/guard/expected${query}`)
      .set(as(who));
  const expectedIds = async (query = '') =>
    ((await expected('guardA', query)).body as Expected[]).map((a) => a.authorizationId);
  const enter = (who: string, body: Record<string, unknown>) =>
    api().post(`${base()}/movements/entries`).set(as(who)).send(body);
  const auditOf = (action: string, entityId: string) =>
    sql<{ actor_user_id: string; detail: Record<string, unknown> }>(
      barrioA,
      'select actor_user_id, detail from audit_log where action = $1 and entity_id = $2',
      [action, entityId],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      idleGuardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    portalPerson = await newPerson(barrioA, 'Rosa del Portal', users.ownerA.id);
    const newPost = async (barrio: string, name: string) =>
      (
        await sql(barrio, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
          barrio,
          await createGate(db, barrio, 'Acceso ' + name),
          name,
        ])
      )[0].id;
    postA = await newPost(barrioA, 'Puesto A');
    postB = await newPost(barrioB, 'Puesto B');
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: postA }).expect(201);
    await api()
      .post(`${base(barrioB)}/shifts`)
      .set(as('guardB'))
      .send({ guardPostId: postB })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el vecino avisa por teléfono', () => {
    test('la guardia carga una invitación de un día a nombre de quien avisó', async () => {
      const { lotId, ownerId } = await freshLot();
      const document = dni();
      const res = await phoneInvite('guardA', {
        lotId,
        calledByPersonId: ownerId,
        guestName: 'Carlos Plomero',
        guestDocument: document,
        plate: 'AB123CD',
        category: 'provider',
        notes: 'Viene a arreglar una pérdida',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        authorizationId: expect.any(String),
        lotId,
        kind: 'single',
        category: 'provider',
        guestName: 'Carlos Plomero',
        guestDocument: document,
        plate: 'AB123CD',
        notes: 'Viene a arreglar una pérdida',
        validFrom: today,
        validUntil: today,
        state: 'valid',
        channel: 'guard_phone',
        inside: null,
      });
      const [owner] = await sql<{ id: string; full_name: string }>(
        barrioA,
        'select id, full_name from persons where id = $1',
        [ownerId],
      );
      expect(res.body.invitedBy).toBe(owner.full_name);
    });

    test('queda en la auditoría con la UF, quién avisó y el invitado', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await phoneInvite('guardA', { lotId, calledByPersonId: ownerId, guestName: 'Lucía Amiga' }).expect(
        201,
      );
      expect(await auditOf('authorization.phone_create', res.body.authorizationId)).toEqual([
        {
          actor_user_id: users.guardA.id,
          detail: { lotId, calledByPersonId: ownerId, guestName: 'Lucía Amiga', category: 'visit' },
        },
      ]);
    });

    test('la visita entra una sola vez con esa invitación, sin volver a consultar a la UF', async () => {
      const { lotId, ownerId } = await freshLot();
      const invited = await phoneInvite('guardA', {
        lotId,
        calledByPersonId: ownerId,
        guestName: 'Pedro Paseo',
      }).expect(201);
      const authorizationId = invited.body.authorizationId as string;
      const first = await enter('guardA', {
        visitor: { fullName: 'Pedro Paseo', documentNumber: dni() },
        lotId,
        authorizationId,
      });
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ basis: 'authorization', category: 'visit' });
      const again = await enter('guardA', {
        visitor: { fullName: 'Pedro Paseo', documentNumber: dni() },
        lotId,
        authorizationId,
        confirmAlreadyInside: true,
      });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'authorization_invalid', reason: 'used' });
    });

    test('el vecino la ve en el portal como cargada por la guardia', async () => {
      const { lotId, ownerId } = await freshLot(true);
      const invited = await phoneInvite('guardA', {
        lotId,
        calledByPersonId: ownerId,
        guestName: 'Mora del Portal',
      }).expect(201);
      const res = await api().get(`${base()}/lots/${lotId}/authorizations`).set(as('ownerA'));
      expect(res.status).toBe(200);
      expect((res.body as Row[]).find((a) => a.id === invited.body.authorizationId)).toMatchObject({
        guestName: 'Mora del Portal',
        channel: 'guard_phone',
        canRevoke: true,
      });
    });

    test('solo puede avisar un residente vigente de esa UF', async () => {
      const { lotId } = await freshLot();
      const employee = await newPerson(barrioA, 'Empleada ' + unique('e'));
      await link(barrioA, lotId, employee, 'employee');
      const formerTenant = await newPerson(barrioA, 'Inquilino Vencido ' + unique('i'));
      await link(barrioA, lotId, formerTenant, 'tenant', '2020-01-31');
      const other = await freshLot();
      for (const calledByPersonId of [employee, formerTenant, other.ownerId]) {
        const res = await phoneInvite('guardA', { lotId, calledByPersonId, guestName: 'Nadie' });
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Esa persona no es residente vigente de la UF: no puede autorizar visitas.');
      }
    });

    test('pide turno abierto en el puesto', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await phoneInvite('idleGuardA', { lotId, calledByPersonId: ownerId, guestName: 'Sin Turno' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('no_shift');
    });

    test('a una UF dada de baja no se le carga nada nuevo', async () => {
      const { lotId, ownerId } = await freshLot();
      await sql(barrioA, `update lots set retired_at = now(), retired_reason = 'Unida a otra' where id = $1`, [lotId]);
      const res = await phoneInvite('guardA', { lotId, calledByPersonId: ownerId, guestName: 'Visita Tarde' });
      expect(res.status).toBe(409);
    });

    test('pide el nombre del invitado y un tipo de ingreso conocido', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await phoneInvite('guardA', {
        lotId,
        calledByPersonId: ownerId,
        guestName: ' ',
        category: 'resident',
      });
      expect(res.status).toBe(400);
      const fields = (res.body.errors as { field: string }[]).map((e) => e.field);
      expect(fields).toEqual(expect.arrayContaining(['guestName', 'category']));
    });

    test('la administración, los vecinos y la guardia de otro barrio no la cargan', async () => {
      const { lotId, ownerId } = await freshLot();
      for (const who of ['adminA', 'ownerA', 'guardB']) {
        const res = await phoneInvite(who, { lotId, calledByPersonId: ownerId, guestName: 'Nadie' });
        expect(res.status).toBe(403);
      }
    });
  });

  describe('acompañantes que llegan sin invitación', () => {
    test('la guardia genera una invitación para cada acompañante que declaró quien invitó', async () => {
      const { lotId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Ana Invitada', { companions: 2 });
      const first = dni();
      const second = dni();
      const res = await companionInvite('guardA', {
        authorizationId: parent,
        companions: [
          { fullName: 'Bruno Acompañante', documentNumber: first },
          { fullName: 'Celia Acompañante', documentNumber: second },
        ],
      });
      expect(res.status).toBe(201);
      expect(res.body).toHaveLength(2);
      expect(res.body[0]).toMatchObject({
        authorizationId: expect.any(String),
        lotId,
        kind: 'single',
        category: 'visit',
        guestName: 'Bruno Acompañante',
        guestDocument: first,
        companions: 0,
        validFrom: today,
        validUntil: today,
        state: 'valid',
        channel: 'guard_companion',
        invitedBy: 'Titular del portal',
        companionOf: { authorizationId: parent, guestName: 'Ana Invitada' },
      });
      expect(res.body[1]).toMatchObject({ guestName: 'Celia Acompañante', guestDocument: second });
    });

    test('cada acompañante entra una sola vez con su invitación, sin consultar a la UF', async () => {
      const { lotId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Dora Invitada', { companions: 1 });
      const document = dni();
      const [companion] = (
        await companionInvite('guardA', {
          authorizationId: parent,
          companions: [{ fullName: 'Ezequiel Amigo', documentNumber: document }],
        }).expect(201)
      ).body as Expected[];
      const entry = await enter('guardA', {
        visitor: { fullName: 'Ezequiel Amigo', documentNumber: document },
        lotId,
        authorizationId: companion.authorizationId,
      });
      expect(entry.status).toBe(201);
      expect(entry.body).toMatchObject({ basis: 'authorization' });
      const again = await enter('guardA', {
        visitor: { fullName: 'Ezequiel Amigo', documentNumber: document },
        lotId,
        authorizationId: companion.authorizationId,
        confirmAlreadyInside: true,
      });
      expect(again.body).toMatchObject({ code: 'authorization_invalid', reason: 'used' });
    });

    test('más acompañantes de los que declaró quien invitó piden que la UF los autorice', async () => {
      const { lotId, ownerId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Fabi Invitada', { companions: 1 });
      await companionInvite('guardA', {
        authorizationId: parent,
        companions: [{ fullName: 'Gabi Primera', documentNumber: dni() }],
      }).expect(201);
      const extra = await companionInvite('guardA', {
        authorizationId: parent,
        companions: [{ fullName: 'Hugo Segundo', documentNumber: dni() }],
      });
      expect(extra.status).toBe(409);
      expect(extra.body.message).toBe(
        'La invitación de Fabi Invitada es para 1 acompañante. Para sumar más, consultá a la UF y marcá quién lo autorizó.',
      );
      const authorized = await companionInvite('guardA', {
        authorizationId: parent,
        calledByPersonId: ownerId,
        companions: [{ fullName: 'Hugo Segundo', documentNumber: dni() }],
      });
      expect(authorized.status).toBe(201);
      const [owner] = await sql<{ full_name: string }>(barrioA, 'select full_name from persons where id = $1', [ownerId]);
      expect(authorized.body[0]).toMatchObject({ guestName: 'Hugo Segundo', invitedBy: owner.full_name });
    });

    test('sin acompañantes declarados también se puede, si la UF lo autoriza', async () => {
      const { lotId, ownerId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Inés Sola');
      const alone = await companionInvite('guardA', {
        authorizationId: parent,
        companions: [{ fullName: 'Juan Sorpresa', documentNumber: dni() }],
      });
      expect(alone.status).toBe(409);
      expect(alone.body.message).toBe(
        'La invitación de Inés Sola es sin acompañantes. Para sumar más, consultá a la UF y marcá quién lo autorizó.',
      );
      const employee = await newPerson(barrioA, 'Empleada ' + unique('e'));
      await link(barrioA, lotId, employee, 'employee');
      const notResident = await companionInvite('guardA', {
        authorizationId: parent,
        calledByPersonId: employee,
        companions: [{ fullName: 'Juan Sorpresa', documentNumber: dni() }],
      });
      expect(notResident.status).toBe(400);
      expect(notResident.body.message).toBe('Esa persona no es residente vigente de la UF: no puede autorizar visitas.');
      await companionInvite('guardA', {
        authorizationId: parent,
        calledByPersonId: ownerId,
        companions: [{ fullName: 'Juan Sorpresa', documentNumber: dni() }],
      }).expect(201);
    });

    test('queda en la auditoría con la invitación de origen, el acompañante y quién autorizó', async () => {
      const { lotId, ownerId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Karina Invitada', { companions: 1 });
      const res = await companionInvite('guardA', {
        authorizationId: parent,
        companions: [
          { fullName: 'Lola Uno', documentNumber: dni() },
          { fullName: 'Mario Dos', documentNumber: dni() },
        ],
        calledByPersonId: ownerId,
      }).expect(201);
      expect(await auditOf('authorization.companion_create', res.body[0].authorizationId)).toEqual([
        {
          actor_user_id: users.guardA.id,
          detail: { lotId, companionOf: parent, guestName: 'Lola Uno', calledByPersonId: ownerId },
        },
      ]);
    });

    test('solo con una invitación que sirve ahora', async () => {
      const { lotId } = await freshLot(true);
      const revoked = await invitation(lotId, portalPerson, 'Anulada Total', { companions: 2, revoked: true });
      // Pasado mañana: la de mañana ya sirve desde las 21 de hoy, por las 3 horas de margen.
      const later = await invitation(lotId, portalPerson, 'Para Pasado Mañana', {
        companions: 2,
        validFrom: addDays(today, 2),
      });
      for (const authorizationId of [revoked, later]) {
        const res = await companionInvite('guardA', {
          authorizationId,
          companions: [{ fullName: 'Nadie Nuevo', documentNumber: dni() }],
        });
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Esa invitación no sirve para entrar ahora: no se le pueden sumar acompañantes.');
      }
    });

    test('pide nombre y documento de cada acompañante', async () => {
      const { lotId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Nora Invitada', { companions: 3 });
      for (const companions of [[], [{ fullName: '', documentNumber: dni() }], [{ fullName: 'Oscar Sin Documento' }]]) {
        expect((await companionInvite('guardA', { authorizationId: parent, companions })).status).toBe(400);
      }
    });

    test('pide turno abierto en el puesto', async () => {
      const { lotId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Paula Invitada', { companions: 1 });
      const res = await companionInvite('idleGuardA', {
        authorizationId: parent,
        companions: [{ fullName: 'Quique Amigo', documentNumber: dni() }],
      });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('no_shift');
    });

    test('la administración, los vecinos y la guardia de otro barrio no las generan', async () => {
      const { lotId } = await freshLot(true);
      const parent = await invitation(lotId, portalPerson, 'Rita Invitada', { companions: 1 });
      const body = { authorizationId: parent, companions: [{ fullName: 'Sara Amiga', documentNumber: dni() }] };
      expect((await companionInvite('adminA', body)).status).toBe(403);
      expect((await companionInvite('ownerA', body)).status).toBe(403);
      expect((await companionInvite('guardB', body, barrioB)).status).toBe(404);
    });
  });

  describe('buscar al vecino que autoriza', () => {
    const authorizers = (who: string, q: string, barrio = barrioA) =>
      api()
        .get(`${base(barrio)}/guard/authorizers`)
        .query({ q })
        .set(as(who));
    let lotId: string;
    let lotCode: string;
    let ownerId: string;
    const surname = 'Autorizante' + unique('x').replace(/[^a-z]/gi, '');

    beforeAll(async () => {
      lotCode = unique('A');
      lotId = await newLot(barrioA, lotCode);
      [{ id: ownerId }] = await sql(
        barrioA,
        'insert into persons (community_id, full_name, phone) values ($1, $2, $3) returning id',
        [barrioA, `Rosa ${surname}`, '11 4777-1234'],
      );
      await link(barrioA, lotId, ownerId, 'owner');
      const employee = await newPerson(barrioA, `Empleada ${surname}`);
      await link(barrioA, lotId, employee, 'employee');
      const formerTenant = await newPerson(barrioA, `Inquilino ${surname}`);
      await link(barrioA, lotId, formerTenant, 'tenant', '2020-01-31');
      const retiredLot = await newLot();
      const retiredOwner = await newPerson(barrioA, `Baja ${surname}`);
      await link(barrioA, retiredLot, retiredOwner, 'owner');
      await sql(barrioA, `update lots set retired_at = now(), retired_reason = 'Unida' where id = $1`, [retiredLot]);
    });

    test('por nombre trae solo a los residentes vigentes, con su UF y su teléfono', async () => {
      const res = await authorizers('guardA', surname.toLowerCase());
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { personId: ownerId, fullName: `Rosa ${surname}`, phone: '11 4777-1234', kind: 'owner', lotId, lotCode },
      ]);
    });

    test('también por UF y por teléfono, aunque se escriba distinto', async () => {
      for (const q of [lotCode, '47771234', '4777-1234']) {
        const ids = ((await authorizers('guardA', q)).body as Row[]).map((r) => r.personId);
        expect(ids).toContain(ownerId);
      }
    });

    test('sin texto no trae nada', async () => {
      expect((await authorizers('guardA', ' ')).body).toEqual([]);
    });

    test('la administración, los vecinos y la guardia de otro barrio no buscan acá', async () => {
      for (const who of ['adminA', 'ownerA', 'guardB']) expect((await authorizers(who, surname)).status).toBe(403);
      expect((await authorizers('guardB', surname, barrioB)).body).toEqual([]);
    });
  });

  describe('esperados hoy', () => {
    test('trae las invitaciones que sirven hoy, con la UF, quién invitó y si avisó por teléfono', async () => {
      const { lotId, ownerId } = await freshLot();
      const single = await invitation(lotId, ownerId, 'Uno Hoy');
      const range = await invitation(lotId, ownerId, 'Rango Hoy', {
        kind: 'range',
        validFrom: addDays(today, -1),
        validUntil: addDays(today, 2),
      });
      const permanent = await invitation(lotId, ownerId, 'Empleada Hoy', {
        kind: 'permanent',
        validFrom: addDays(today, -30),
      });
      const phoned = await phoneInvite('guardA', {
        lotId,
        calledByPersonId: ownerId,
        guestName: 'Telefónica Hoy',
      }).expect(201);
      const res = await expected('guardA', `?lotId=${lotId}`);
      expect(res.status).toBe(200);
      const list = res.body as Expected[];
      expect(list.map((a) => a.authorizationId).sort()).toEqual(
        [single, range, permanent, phoned.body.authorizationId as string].sort(),
      );
      expect(list.find((a) => a.authorizationId === single)).toMatchObject({
        lotId,
        lotCode: expect.any(String),
        guestName: 'Uno Hoy',
        invitedBy: 'Titular del portal',
        state: 'valid',
        channel: 'portal',
      });
      expect(list.find((a) => a.authorizationId === phoned.body.authorizationId)).toMatchObject({
        channel: 'guard_phone',
      });
    });

    test('no trae las de otro día, las anuladas, las ya usadas ni las de quien dejó de ser residente', async () => {
      const { lotId, ownerId } = await freshLot();
      const tomorrow = await invitation(lotId, ownerId, 'Mañana', { validFrom: addDays(today, 1) });
      const yesterday = await invitation(lotId, ownerId, 'Ayer', { validFrom: addDays(today, -1) });
      const otherWeekday = await invitation(lotId, ownerId, 'Otro Día', {
        kind: 'permanent',
        validFrom: addDays(today, -30),
        weekdays: [(todayWeekday % 7) + 1],
      });
      const revoked = await invitation(lotId, ownerId, 'Anulada', { revoked: true });
      const used = await invitation(lotId, ownerId, 'Usada');
      await enter('guardA', {
        visitor: { fullName: 'Usada', documentNumber: dni() },
        lotId,
        authorizationId: used,
      }).expect(201);
      const gone = await newPerson(barrioA, 'Inquilina Vencida ' + unique('g'));
      await link(barrioA, lotId, gone, 'tenant', '2020-01-31');
      const fromGone = await invitation(lotId, gone, 'De Quien Se Fue');
      const ids = await expectedIds(`?lotId=${lotId}`);
      for (const id of [tomorrow, yesterday, otherWeekday, revoked, used, fromGone]) expect(ids).not.toContain(id);
    });

    test('sin UF trae las de todo el barrio, ordenadas por UF', async () => {
      const first = await freshLot();
      const second = await freshLot();
      const a = await invitation(first.lotId, first.ownerId, 'Barrio Uno');
      const b = await invitation(second.lotId, second.ownerId, 'Barrio Dos');
      const list = (await expected('guardA')).body as Expected[];
      expect(list.map((x) => x.authorizationId)).toEqual(expect.arrayContaining([a, b]));
      const codes = list.map((x) => x.lotCode as string);
      expect(codes).toEqual([...codes].sort((x, y) => x.localeCompare(y, 'es', { numeric: true })));
    });

    test('dice si el invitado ya está adentro', async () => {
      const { lotId, ownerId } = await freshLot();
      const range = await invitation(lotId, ownerId, 'Adentro Ya', { kind: 'range', validUntil: addDays(today, 1) });
      const entry = await enter('guardA', {
        visitor: { fullName: 'Adentro Ya', documentNumber: dni() },
        lotId,
        authorizationId: range,
      }).expect(201);
      const found = ((await expected('guardA', `?lotId=${lotId}`)).body as Expected[]).find(
        (a) => a.authorizationId === range,
      );
      expect(found?.inside).toMatchObject({ entryId: entry.body.id });
    });

    test('la ven quienes registran en el puesto, aunque no tengan turno abierto', async () => {
      for (const who of ['supervisorA', 'chiefA', 'idleGuardA']) expect((await expected(who)).status).toBe(200);
    });

    test('la administración, los vecinos y la guardia de otro barrio no la ven', async () => {
      for (const who of ['adminA', 'ownerA', 'guardB']) expect((await expected(who)).status).toBe(403);
      expect((await expected('guardB', '', barrioB)).body).toEqual([]);
    });

    test('una UF mal escrita en el filtro se rechaza', async () => {
      expect((await expected('guardA', '?lotId=no-es-una-uf')).status).toBe(400);
    });
  });

  describe('a pie o en vehículo, y proveedores', () => {
    test('una visita en vehículo queda con la patente, la marca y el color, también en Adentro ahora', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await enter('guardA', {
        visitor: { fullName: 'Visita en Auto', documentNumber: dni() },
        lotId,
        plate: 'AC456EF',
        vehicle: 'Ford Ka gris',
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ plate: 'AC456EF', vehicle: 'Ford Ka gris' });
      const inside = (await api().get(`${base()}/movements/inside`).set(as('guardA')).expect(200)).body as Row[];
      expect(inside.find((m) => m.entryId === res.body.id)).toMatchObject({
        plate: 'AC456EF',
        vehicle: 'Ford Ka gris',
      });
    });

    test('la salida conserva el vehículo con el que entró', async () => {
      const { lotId, ownerId } = await freshLot();
      const entry = await enter('guardA', {
        visitor: { fullName: 'Sale en Auto', documentNumber: dni() },
        lotId,
        plate: 'AD789GH',
        vehicle: 'Fiat Cronos blanco',
        approval: { answeredByPersonId: ownerId },
      }).expect(201);
      const exit = await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ entryId: entry.body.id });
      expect(exit.status).toBe(201);
      expect(exit.body).toMatchObject({ plate: 'AD789GH', vehicle: 'Fiat Cronos blanco' });
    });

    test('a pie no lleva patente ni vehículo', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await enter('guardA', {
        visitor: { fullName: 'Visita a Pie', documentNumber: dni() },
        lotId,
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ plate: null, vehicle: null });
    });

    test('un vehículo sin patente se rechaza', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await enter('guardA', {
        visitor: { fullName: 'Auto sin Patente', documentNumber: dni() },
        lotId,
        vehicle: 'Peugeot 208 rojo',
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field: 'plate', message: 'Cargá la patente del vehículo' }]);
    });

    test('un proveedor sin invitación entra como proveedor con la aprobación de la UF', async () => {
      const { lotId, ownerId } = await freshLot();
      const res = await enter('guardA', {
        visitor: { fullName: 'Gas del Sur', documentNumber: dni() },
        lotId,
        category: 'provider',
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ category: 'provider', basis: 'consultation' });
    });

    test('la consulta por el portal también acepta proveedores', async () => {
      const { lotId } = await freshLot(true);
      const res = await api()
        .post(`${base()}/consultation-requests`)
        .set(as('guardA'))
        .send({ visitor: { fullName: 'Proveedor Portal', documentNumber: dni() }, lotId, category: 'provider' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ category: 'provider' });
    });
  });
});
