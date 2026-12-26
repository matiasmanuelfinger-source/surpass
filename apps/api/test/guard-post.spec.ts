import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/** JPEG mínimo: alcanza con el encabezado y el cierre para que la API lo tome como foto. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

describe('puesto de guardia', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  let post1: string;
  let post2: string;
  let postB: string;
  let lot10: string;
  let lot20: string;
  let lotB: string;
  let ana: string; // titular de la UF 10, con teléfono
  let beto: string; // conviviente de la UF 10
  let emi: string; // empleada de la UF 10
  let tito: string; // inquilino de la UF 20 con alquiler vencido
  let dora: string; // titular de la UF 20
  const anaDni = '27' + String(Date.now()).slice(-6);
  const platePrefix = 'GD';
  const anaPlate = `${platePrefix}${String(100 + (Date.now() % 900))}AA`;

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  /** DNI de 8 dígitos distinto en cada llamada. */
  const dni = () => String(31_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);

  const newLot = async (barrio: string, code = unique('L')) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const newPerson = async (barrio: string, fullName: string, extra: { document?: string; phone?: string } = {}) =>
    (
      await sql(
        barrio,
        'insert into persons (community_id, full_name, document_number, phone) values ($1, $2, $3, $4) returning id',
        [barrio, fullName, extra.document ?? null, extra.phone ?? null],
      )
    )[0].id;
  const link = (barrio: string, lotId: string, personId: string, kind: string, validUntil: string | null = null) =>
    sql(barrio, 'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)', [
      barrio,
      lotId,
      personId,
      kind,
      validUntil,
    ]);
  const newPost = async (barrio: string, gateId: string, name: string) =>
    (
      await sql(barrio, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
        barrio,
        gateId,
        name,
      ])
    )[0].id;

  /** UF nueva con un titular vigente, para pruebas que no deben pisarse entre sí. */
  const freshLot = async () => {
    const lotId = await newLot(barrioA);
    const ownerId = await newPerson(barrioA, 'Titular ' + unique('t'), { phone: '11 5555-0000' });
    await link(barrioA, lotId, ownerId, 'owner');
    return { lotId, ownerId };
  };

  const openShift = (who: string, guardPostId = post1, barrio = barrioA) =>
    api().post(`${base(barrio)}/shifts`).set(as(who)).send({ guardPostId });
  /** Cerrar el turno cierra también esa sesión: para seguir, el guardia vuelve a ingresar. */
  const closeShift = async (who: string, barrio = barrioA) => {
    const res = await api().post(`${base(barrio)}/shifts/current/close`).set(as(who));
    if (res.status === 200) tokens[who] = await login(app, users[who]);
    return res;
  };
  const enter = (who: string, body: Record<string, unknown>, barrio = barrioA) =>
    api().post(`${base(barrio)}/movements/entries`).set(as(who)).send(body);
  const leave = (who: string, body: Record<string, unknown>) =>
    api().post(`${base()}/movements/exits`).set(as(who)).send(body);
  const reject = (who: string, body: Record<string, unknown>) =>
    api().post(`${base()}/rejections`).set(as(who)).send(body);
  const correct = (who: string, movementId: string, body: Record<string, unknown>) =>
    api().post(`${base()}/movements/${movementId}/corrections`).set(as(who)).send(body);
  const inside = async (who = 'guardA') =>
    (await api().get(`${base()}/movements/inside`).set(as(who)).expect(200)).body as { entryId: string }[];
  const list = async (who = 'guardA', query = '') =>
    (await api().get(`${base()}/movements${query}`).set(as(who)).expect(200)).body as {
      movements: Record<string, unknown>[];
      rejections: Record<string, unknown>[];
      total: number;
    };
  const lookup = (who: string, query: string, barrio = barrioA) =>
    api().post(`${base(barrio)}/guard/lookup`).set(as(who)).send({ query });

  /** Visita aprobada por teléfono por el titular de una UF nueva. Devuelve el ingreso. */
  const visitorIn = async (extra: Record<string, unknown> = {}, who = 'guardA') => {
    const { lotId, ownerId } = await freshLot();
    const res = await enter(who, {
      visitor: { fullName: 'Visita ' + unique('v'), documentNumber: dni() },
      lotId,
      approval: { answeredByPersonId: ownerId },
      ...extra,
    });
    expect(res.status).toBe(201);
    return { ...(res.body as { id: string; fullName: string; documentNumber: string }), lotId, ownerId };
  };

  const auditOf = async (action: string, entityId: string) =>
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
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardA2: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardA3: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);

    const gateA = await createGate(db, barrioA, 'Acceso principal');
    post1 = await newPost(barrioA, gateA, 'Puesto 1');
    post2 = await newPost(barrioA, gateA, 'Puesto 2');
    postB = await newPost(barrioB, await createGate(db, barrioB, 'Acceso B'), 'Puesto B');

    lot10 = await newLot(barrioA, '10');
    lot20 = await newLot(barrioA, '20');
    lotB = await newLot(barrioB, '10');
    ana = await newPerson(barrioA, 'Ana Gómez', { document: anaDni, phone: '11 4444-1111' });
    beto = await newPerson(barrioA, 'Beto Gómez', { document: dni() });
    emi = await newPerson(barrioA, 'Emilia Ruiz', { document: dni() });
    tito = await newPerson(barrioA, 'Tito Vencido', { document: dni() });
    dora = await newPerson(barrioA, 'Dora Paz', { document: dni(), phone: '11 4444-2222' });
    await link(barrioA, lot10, ana, 'owner');
    await link(barrioA, lot10, beto, 'cohabitant');
    await link(barrioA, lot10, emi, 'employee');
    await link(barrioA, lot20, tito, 'tenant', '2020-01-31');
    await link(barrioA, lot20, dora, 'owner');
    await sql(barrioA, 'insert into vehicles (community_id, lot_id, person_id, plate, brand, color) values ($1, $2, $3, $4, $5, $6)', [
      barrioA,
      lot10,
      ana,
      anaPlate,
      'Toyota',
      'Gris',
    ]);
    const anaInB = await newPerson(barrioB, 'Ana Gómez de Otro Barrio', { document: dni() });
    await link(barrioB, lotB, anaInB, 'owner');

    // Turnos que quedan abiertos durante toda la suite.
    await openShift('guardA', post1).expect(201);
    await openShift('guardA2', post2).expect(201);
    await openShift('supervisorA', post1).expect(201);
    await openShift('guardB', postB, barrioB).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('turnos', () => {
    test('sin turno abierto, el turno actual viene vacío', async () => {
      const res = await api().get(`${base()}/shifts/current`).set(as('guardA3'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ shift: null });
    });

    test('un guardia toma un puesto y el turno queda abierto con el nombre del puesto y del acceso', async () => {
      const opened = await openShift('guardA3', post2);
      expect(opened.status).toBe(201);
      expect(opened.body).toEqual({
        id: expect.any(String),
        guardPostId: post2,
        guardPostName: 'Puesto 2',
        gateName: 'Acceso principal',
        startedAt: expect.any(String),
        endedAt: null,
      });
      const current = await api().get(`${base()}/shifts/current`).set(as('guardA3'));
      expect(current.body).toEqual({ shift: opened.body });
      expect(await auditOf('shift.open', opened.body.id)).toEqual([
        { actor_user_id: users.guardA3.id, detail: { guardPostId: post2 } },
      ]);
      expect((await closeShift('guardA3')).status).toBe(200);
    });

    test('no se puede tomar un segundo puesto con un turno abierto', async () => {
      const again = await openShift('guardA', post2);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ya tenés un turno abierto. Cerralo antes de tomar otro puesto.');
    });

    test('dos guardias pueden compartir el mismo puesto', async () => {
      const current = await api().get(`${base()}/shifts/current`).set(as('supervisorA'));
      expect(current.body.shift.guardPostId).toBe(post1);
    });

    test('un puesto de otro barrio o que no existe responde 404', async () => {
      await closeShift('guardA3');
      const other = await openShift('guardA3', postB);
      expect(other.status).toBe(404);
      expect(other.body.message).toBe('El puesto no existe en este barrio');
      const missing = await openShift('guardA3', '00000000-0000-4000-8000-000000000000');
      expect(missing.status).toBe(404);
    });

    test.each(['adminA', 'ownerA', 'guardB'])('%s no puede tomar un puesto del barrio', async (who) => {
      expect((await openShift(who, post1)).status).toBe(403);
    });

    test('cerrar el turno devuelve el resumen y deja al guardia sin turno', async () => {
      await openShift('guardA3', post2).expect(201);
      const first = await visitorIn({}, 'guardA3');
      await visitorIn({}, 'guardA3');
      await leave('guardA3', { entryId: first.id }).expect(201);
      const { lotId, ownerId } = await freshLot();
      await reject('guardA3', { visitor: { fullName: 'Vendedor Ambulante' }, lotId, answeredByPersonId: ownerId }).expect(201);

      const closed = await closeShift('guardA3');
      expect(closed.status).toBe(200);
      expect(closed.body).toEqual({
        id: expect.any(String),
        guardPostId: post2,
        guardPostName: 'Puesto 2',
        gateName: 'Acceso principal',
        startedAt: expect.any(String),
        endedAt: expect.any(String),
        summary: { entries: 2, exits: 1, rejections: 1, inside: expect.any(Number), logbookEntries: 0 },
      });
      expect(closed.body.summary.inside).toBeGreaterThanOrEqual(1);
      const current = await api().get(`${base()}/shifts/current`).set(as('guardA3'));
      expect(current.body).toEqual({ shift: null });
      expect(await auditOf('shift.close', closed.body.id)).toHaveLength(1);
    });

    test('la lista de puestos para tomar muestra el acceso y quién está de turno en cada uno', async () => {
      const res = await api().get(`${base()}/guard/posts`).set(as('guardA3'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { id: post1, name: 'Puesto 1', gateName: 'Acceso principal', onDuty: ['Usuario de Prueba', 'Usuario de Prueba'] },
        { id: post2, name: 'Puesto 2', gateName: 'Acceso principal', onDuty: ['Usuario de Prueba'] },
      ]);
      expect((await api().get(`${base()}/guard/posts`).set(as('adminA'))).status).toBe(403);
      expect((await api().get(`${base()}/guard/posts`).set(as('guardB'))).status).toBe(403);
    });

    test('cerrar sin turno abierto responde 409', async () => {
      const res = await closeShift('guardA3');
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('No tenés un turno abierto.');
    });
  });

  describe('búsqueda en el puesto', () => {
    test('por parte del nombre devuelve la persona con sus UF y si el vínculo está vigente', async () => {
      const res = await lookup('guardA', 'ana góm');
      expect(res.status).toBe(200);
      expect(res.body.scan).toBeNull();
      expect(res.body.persons).toEqual([
        {
          personId: ana,
          fullName: 'Ana Gómez',
          documentNumber: anaDni,
          curfewTime: null,
          insuranceUntil: null,
          trade: null,
          company: null,
          papers: { backgroundCheckOn: null, driverLicenseUntil: null, monotributoUntil: null },
          behavior: null,
          links: [{ lotId: lot10, lotCode: '10', kind: 'owner', current: true, resident: true }],
          inside: null,
        },
      ]);
    });

    test('la búsqueda por nombre no distingue acentos ni mayúsculas', async () => {
      const res = await lookup('guardA', 'ANA GOMEZ');
      expect(res.body.persons.map((p: { personId: string }) => p.personId)).toEqual([ana]);
    });

    test('por número de documento, con o sin puntos', async () => {
      const dotted = `${anaDni.slice(0, 2)}.${anaDni.slice(2, 5)}.${anaDni.slice(5)}`;
      const res = await lookup('guardA', dotted);
      expect(res.body.persons.map((p: { personId: string }) => p.personId)).toEqual([ana]);
    });

    test('la lectura de un DNI devuelve los datos leídos y la persona si está en el padrón', async () => {
      const res = await lookup('guardA', `00123456789@GOMEZ@ANA@F@${anaDni}@B@22/11/1984@12/03/2018@204`);
      expect(res.body.scan).toEqual({ fullName: 'Ana Gomez', documentNumber: anaDni, birthDate: '1984-11-22' });
      expect(res.body.persons.map((p: { personId: string }) => p.personId)).toEqual([ana]);
    });

    test('la lectura de un DNI que no está en el padrón devuelve solo los datos leídos', async () => {
      const res = await lookup('guardA', '00123456789@DESCONOCIDO@PEDRO@M@19888777@A@01/01/1970@12/03/2018@204');
      expect(res.body.scan).toEqual({ fullName: 'Pedro Desconocido', documentNumber: '19888777', birthDate: '1970-01-01' });
      expect(res.body.persons).toEqual([]);
    });

    test('un vínculo vencido se informa como no vigente', async () => {
      const res = await lookup('guardA', 'Tito Vencido');
      expect(res.body.persons[0].links).toEqual([
        { lotId: lot20, lotCode: '20', kind: 'tenant', current: false, resident: false },
      ]);
    });

    test('una empleada vigente no cuenta como residente', async () => {
      const res = await lookup('guardA', 'Emilia Ruiz');
      expect(res.body.persons[0].links).toEqual([
        { lotId: lot10, lotCode: '10', kind: 'employee', current: true, resident: false },
      ]);
    });

    test('por patente devuelve el vehículo con su UF y la persona a la que pertenece', async () => {
      const spaced = `${anaPlate.slice(0, 2)} ${anaPlate.slice(2, 5)} ${anaPlate.slice(5)}`.toLowerCase();
      const res = await lookup('guardA', spaced);
      expect(res.body.vehicles).toEqual([
        { plate: anaPlate, brand: 'Toyota', model: null, color: 'Gris', lotId: lot10, lotCode: '10', personId: ana },
      ]);
      expect(res.body.persons.map((p: { personId: string }) => p.personId)).toEqual([ana]);
    });

    test('por código de UF devuelve la UF', async () => {
      const res = await lookup('guardA', '20');
      expect(res.body.lots).toContainEqual({ lotId: lot20, code: '20', block: null });
    });

    test('informa si la persona buscada figura adentro y la lista entre quienes pueden salir', async () => {
      const visit = await visitorIn({ plate: 'ZZ111ZZ' });
      const res = await lookup('guardA', visit.documentNumber);
      expect(res.body.inside).toEqual([
        {
          entryId: visit.id,
          fullName: visit.fullName,
          documentNumber: visit.documentNumber,
          plate: 'ZZ111ZZ',
          ridesWithPlate: null,
          category: 'visit',
          lotCode: expect.any(String),
          since: expect.any(String),
        },
      ]);
      const byPlate = await lookup('guardA', 'zz 111 zz');
      expect(byPlate.body.inside.map((i: { entryId: string }) => i.entryId)).toEqual([visit.id]);
    });

    test('no trae nada de otro barrio', async () => {
      const res = await lookup('guardB', 'Ana Gómez', barrioB);
      expect(res.body.persons.map((p: { fullName: string }) => p.fullName)).toEqual(['Ana Gómez de Otro Barrio']);
    });

    test('una búsqueda vacía responde 400', async () => {
      expect((await lookup('guardA', '   ')).status).toBe(400);
    });

    test.each(['adminA', 'ownerA', 'guardB'])('%s no puede buscar en el puesto del barrio', async (who) => {
      expect((await lookup(who, 'Ana')).status).toBe(403);
    });

    test('la ficha de la UF muestra a quién llamar: residentes vigentes con teléfono y quién puede autorizar', async () => {
      const res = await api().get(`${base()}/guard/lots/${lot10}`).set(as('guardA'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        lotId: lot10,
        code: '10',
        block: null,
        residents: [
          { personId: ana, fullName: 'Ana Gómez', kind: 'owner', phone: '11 4444-1111', canApprove: true },
          { personId: beto, fullName: 'Beto Gómez', kind: 'cohabitant', phone: null, canApprove: true },
          { personId: emi, fullName: 'Emilia Ruiz', kind: 'employee', phone: null, canApprove: false },
        ],
        portalRecipients: [],
      });
    });

    test('la ficha de la UF no incluye vínculos vencidos', async () => {
      const res = await api().get(`${base()}/guard/lots/${lot20}`).set(as('guardA'));
      expect(res.body.residents.map((r: { personId: string }) => r.personId)).toEqual([dora]);
    });

    test('la ficha de una UF de otro barrio responde 404 y la administración no la ve', async () => {
      expect((await api().get(`${base()}/guard/lots/${lotB}`).set(as('guardA'))).status).toBe(404);
      expect((await api().get(`${base()}/guard/lots/${lot10}`).set(as('adminA'))).status).toBe(403);
    });
  });

  describe('ingresos', () => {
    test('sin turno abierto no se registra nada', async () => {
      const res = await enter('guardA3', { personId: ana, lotId: lot10 });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'no_shift', message: 'Primero tomá un puesto para empezar tu turno.' });
    });

    test('un residente con vínculo vigente entra en un paso', async () => {
      const res = await enter('guardA', { personId: ana, lotId: lot10, plate: 'ab 123 cd', companions: 2 });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        originId: res.body.id,
        direction: 'entry',
        occurredAt: expect.any(String),
        category: 'resident',
        method: 'manual',
        personId: ana,
        fullName: 'Ana Gómez',
        documentNumber: anaDni,
        lotId: lot10,
        lotCode: '10',
        plate: 'AB123CD',
        companions: 2,
        notes: null,
        basis: 'registry',
        approvedBy: null,
        approvalChannel: null,
        authorizationId: null,
        invitedBy: null,
        workerId: null,
        eventGuestId: null,
        recordedOffline: false,
        reviewFlags: [],
        vehicle: null,
        overrideReason: null,
        maxStayMinutes: null,
        curfewAt: null,
        entryId: null,
        guardName: 'Usuario de Prueba',
        guardPostName: 'Puesto 1',
        gateName: 'Acceso principal',
        hasPhoto: false,
        correction: null,
        voided: false,
      });
      expect(await auditOf('movement.entry', res.body.id)).toEqual([
        { actor_user_id: users.guardA.id, detail: { lotId: lot10, category: 'resident', basis: 'registry' } },
      ]);
    });

    test('una empleada con vínculo vigente entra sin consulta y queda como empleada', async () => {
      const res = await enter('guardA', { personId: emi, lotId: lot10, confirmAlreadyInside: true });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ category: 'employee', basis: 'registry' });
    });

    test.each([
      ['una persona del padrón que va a una UF que no es el suyo', () => ({ personId: ana, lotId: lot20 })],
      ['una persona con el vínculo vencido', () => ({ personId: tito, lotId: lot20 })],
      ['una visita que no está en el padrón', () => ({ visitor: { fullName: 'Carla Visita' }, lotId: lot10 })],
    ])('%s necesita la aprobación de la UF', async (_who, body) => {
      const res = await enter('guardA', body());
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        code: 'needs_approval',
        message: 'No tiene autorización vigente para esa UF. Consultá a la UF antes de registrar el ingreso.',
      });
    });

    test('una visita aprobada por un residente entra y queda asentado quién autorizó', async () => {
      const document = dni();
      const res = await enter('guardA', {
        visitor: { fullName: '  Carla Visita ', documentNumber: document },
        lotId: lot10,
        approval: { answeredByPersonId: beto },
        notes: 'Viene al cumpleaños',
        method: 'dni_scan',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        category: 'visit',
        method: 'dni_scan',
        personId: null,
        fullName: 'Carla Visita',
        documentNumber: document,
        basis: 'consultation',
        approvedBy: 'Beto Gómez',
        notes: 'Viene al cumpleaños',
        maxStayMinutes: null,
      });
      const consultations = await sql<{ outcome: string; answered_by_person_id: string; visitor_name: string }>(
        barrioA,
        'select outcome, answered_by_person_id, visitor_name from consultations where visitor_document = $1',
        [document],
      );
      expect(consultations).toEqual([{ outcome: 'approved', answered_by_person_id: beto, visitor_name: 'Carla Visita' }]);
    });

    test('una persona con vínculo vencido entra si un residente vigente la aprueba', async () => {
      const res = await enter('guardA', { personId: tito, lotId: lot20, approval: { answeredByPersonId: dora } });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ personId: tito, category: 'visit', basis: 'consultation', approvedBy: 'Dora Paz' });
    });

    test.each([
      ['una empleada de la UF', () => emi, () => lot10],
      ['un residente de otra UF', () => dora, () => lot10],
      ['un inquilino con el alquiler vencido', () => tito, () => lot20],
    ])('no puede autorizar %s', async (_who, person, lot) => {
      const res = await enter('guardA', {
        visitor: { fullName: 'Visita Sin Suerte' },
        lotId: lot(),
        approval: { answeredByPersonId: person() },
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Solo puede autorizar un residente vigente de la UF.');
    });

    test('un delivery y un servicio entran con permanencia máxima; una visita, sin límite', async () => {
      const delivery = await visitorIn({ category: 'delivery' });
      const service = await visitorIn({ category: 'service' });
      expect(delivery).toMatchObject({ category: 'delivery', maxStayMinutes: 60 });
      expect(service).toMatchObject({ category: 'service', maxStayMinutes: 240 });
    });

    test('la permanencia máxima se toma de la configuración del barrio si está definida', async () => {
      const barrio = await createCommunity(db);
      await db.query(`update communities set settings = '{"stayLimits": {"delivery": 25}}' where id = $1`, [barrio]);
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      tokens.guardC = await login(app, guard);
      const post = await newPost(barrio, await createGate(db, barrio, 'Acceso'), 'Puesto');
      const lotId = await newLot(barrio);
      const ownerId = await newPerson(barrio, 'Titular');
      await link(barrio, lotId, ownerId, 'owner');
      await openShift('guardC', post, barrio).expect(201);
      const body = { visitor: { fullName: 'Repartidor' }, lotId, approval: { answeredByPersonId: ownerId } };
      const delivery = await enter('guardC', { ...body, category: 'delivery' }, barrio);
      const service = await enter('guardC', { ...body, category: 'service' }, barrio);
      expect(delivery.body.maxStayMinutes).toBe(25);
      expect(service.body.maxStayMinutes).toBe(240);
    });

    test.each([
      ['sin persona ni datos de la visita', { lotId: 'LOT' }],
      ['con persona y datos de visita a la vez', { personId: 'ANA', visitor: { fullName: 'Otra' }, lotId: 'LOT' }],
      ['con nombre vacío', { visitor: { fullName: '  ' }, lotId: 'LOT' }],
      ['con documento inválido', { visitor: { fullName: 'Visita', documentNumber: '12' }, lotId: 'LOT' }],
      ['con patente inválida', { personId: 'ANA', lotId: 'LOT', plate: 'X' }],
      ['con acompañantes negativos', { personId: 'ANA', lotId: 'LOT', companions: -1 }],
      ['con una categoría que no es de visita', { visitor: { fullName: 'Visita' }, lotId: 'LOT', category: 'resident' }],
      ['sin UF', { personId: 'ANA' }],
    ])('un ingreso %s responde 400', async (_what, body) => {
      const filled = JSON.parse(JSON.stringify(body).replace('"LOT"', `"${lot10}"`).replace('"ANA"', `"${ana}"`));
      expect((await enter('guardA', filled)).status).toBe(400);
    });

    test('una UF o una persona de otro barrio responden 404', async () => {
      const otherLot = await enter('guardA', { personId: ana, lotId: lotB });
      expect(otherLot.status).toBe(404);
      expect(otherLot.body.message).toBe('La UF no existe en este barrio');
      const otherPerson = await enter('guardA', { personId: '00000000-0000-4000-8000-000000000000', lotId: lot10 });
      expect(otherPerson.status).toBe(404);
      expect(otherPerson.body.message).toBe('La persona no existe en este barrio');
    });

    test.each(['adminA', 'ownerA', 'guardB'])('%s no puede registrar ingresos en el barrio', async (who) => {
      expect((await enter(who, { personId: ana, lotId: lot10 })).status).toBe(403);
    });

    describe('persona que ya figura adentro', () => {
      test('el sistema avisa antes de registrar otro ingreso', async () => {
        const first = await visitorIn();
        const again = await enter('guardA2', {
          visitor: { fullName: first.fullName, documentNumber: first.documentNumber },
          lotId: first.lotId,
          approval: { answeredByPersonId: first.ownerId },
        });
        expect(again.status).toBe(409);
        expect(again.body).toEqual({
          code: 'already_inside',
          message: 'Esta persona figura adentro y no registró la salida.',
          inside: { entryId: first.id, since: expect.any(String), lotCode: expect.any(String) },
        });
      });

      test('si el guardia confirma, se cierra la permanencia anterior y se registra el ingreso nuevo', async () => {
        const first = await visitorIn();
        const again = await enter('guardA2', {
          visitor: { fullName: first.fullName, documentNumber: first.documentNumber },
          lotId: first.lotId,
          approval: { answeredByPersonId: first.ownerId },
          confirmAlreadyInside: true,
        });
        expect(again.status).toBe(201);
        const open = (await inside()).map((i) => i.entryId);
        expect(open).toContain(again.body.id);
        expect(open).not.toContain(first.id);
        const closing = await sql<{ method: string; guard_user_id: string }>(
          barrioA,
          "select method, guard_user_id from movements where direction = 'exit' and entry_origin_id = $1",
          [first.id],
        );
        expect(closing).toEqual([{ method: 'regularization', guard_user_id: users.guardA2.id }]);
      });

      test('una empleada del padrón que figura adentro también dispara el aviso', async () => {
        const { lotId } = await freshLot();
        const worker = await newPerson(barrioA, 'Jardinero ' + unique('j'));
        await link(barrioA, lotId, worker, 'employee');
        await enter('guardA', { personId: worker, lotId }).expect(201);
        const again = await enter('guardA', { personId: worker, lotId });
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('already_inside');
      });

      test('un residente puede entrar varias veces sin aviso', async () => {
        const { lotId, ownerId } = await freshLot();
        await enter('guardA', { personId: ownerId, lotId }).expect(201);
        await enter('guardA', { personId: ownerId, lotId }).expect(201);
      });
    });

    describe('foto tomada en el puesto', () => {
      test('se guarda con el ingreso y se puede ver después', async () => {
        const visit = await visitorIn({ photo: photoOf(JPEG) });
        expect(visit).toMatchObject({ hasPhoto: true });
        const photo = await api().get(`${base()}/movements/${visit.id}/photo`).set(as('guardA2')).buffer(true);
        expect(photo.status).toBe(200);
        expect(photo.headers['content-type']).toBe('image/jpeg');
        expect(photo.headers['cache-control']).toBe('private, no-store');
        expect(Buffer.compare(photo.body, JPEG)).toBe(0);
      });

      test('la foto del ingreso también se ve desde el egreso', async () => {
        const visit = await visitorIn({ photo: photoOf(JPEG) });
        const exit = await leave('guardA', { entryId: visit.id });
        expect(exit.body.hasPhoto).toBe(true);
        const photo = await api().get(`${base()}/movements/${exit.body.id}/photo`).set(as('adminA'));
        expect(photo.status).toBe(200);
      });

      test.each([
        ['otro tipo de imagen', photoOf(JPEG, 'image/png')],
        ['un archivo que no es JPEG', photoOf(Buffer.from('<svg onload="alert(1)"/>'))],
        ['texto suelto', 'no es una foto'],
        ['una foto de más de 400 KB', photoOf(Buffer.concat([JPEG.subarray(0, 4), Buffer.alloc(400_001), JPEG.subarray(-2)]))],
      ])('rechaza %s', async (_what, photo) => {
        const { lotId, ownerId } = await freshLot();
        const res = await enter('guardA', {
          visitor: { fullName: 'Visita con Foto' },
          lotId,
          approval: { answeredByPersonId: ownerId },
          photo,
        });
        expect(res.status).toBe(400);
      });

      test('un movimiento sin foto responde 404, y la foto no se ve desde otro barrio ni sin permiso', async () => {
        const without = await visitorIn();
        expect((await api().get(`${base()}/movements/${without.id}/photo`).set(as('guardA'))).status).toBe(404);
        const withPhoto = await visitorIn({ photo: photoOf(JPEG) });
        expect((await api().get(`${base()}/movements/${withPhoto.id}/photo`).set(as('ownerA'))).status).toBe(403);
        expect((await api().get(`${base()}/movements/${withPhoto.id}/photo`).set(as('guardB'))).status).toBe(403);
        expect((await api().get(`${base(barrioB)}/movements/${withPhoto.id}/photo`).set(as('guardB'))).status).toBe(404);
      });
    });
  });

  describe('rechazos', () => {
    test('el rechazo de un residente queda registrado con quién rechazó', async () => {
      const { lotId, ownerId } = await freshLot();
      const document = dni();
      const res = await reject('guardA', {
        visitor: { fullName: 'Vendedor Insistente', documentNumber: document },
        lotId,
        answeredByPersonId: ownerId,
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        createdAt: expect.any(String),
        lotId,
        lotCode: expect.any(String),
        visitorName: 'Vendedor Insistente',
        visitorDocument: document,
        answeredBy: expect.stringContaining('Titular'),
        channel: 'phone',
        guardName: 'Usuario de Prueba',
        guardPostName: 'Puesto 1',
      });
      expect(await auditOf('visit.reject', res.body.id)).toEqual([
        { actor_user_id: users.guardA.id, detail: { lotId, answeredByPersonId: ownerId } },
      ]);
    });

    test('solo un residente vigente de la UF puede rechazar, y hace falta un turno', async () => {
      const notResident = await reject('guardA', { visitor: { fullName: 'Visita' }, lotId: lot10, answeredByPersonId: emi });
      expect(notResident.status).toBe(400);
      const noShift = await reject('guardA3', { visitor: { fullName: 'Visita' }, lotId: lot10, answeredByPersonId: ana });
      expect(noShift.status).toBe(409);
      expect(noShift.body.code).toBe('no_shift');
      expect((await reject('adminA', { visitor: { fullName: 'Visita' }, lotId: lot10, answeredByPersonId: ana })).status).toBe(403);
    });

    describe('después de un rechazo', () => {
      let lotId: string;
      let ownerId: string;
      let otherResident: string;
      const visitor = { fullName: 'Rolo Rechazado', documentNumber: '' };

      beforeAll(async () => {
        ({ lotId, ownerId } = await freshLot());
        otherResident = await newPerson(barrioA, 'Conviviente ' + unique('c'));
        await link(barrioA, lotId, otherResident, 'cohabitant');
        visitor.documentNumber = dni();
        await reject('guardA', { visitor, lotId, answeredByPersonId: ownerId }).expect(201);
      });

      test('el guardia no puede registrar el ingreso aunque otro residente apruebe: vale la primera respuesta', async () => {
        const res = await enter('guardA2', { visitor, lotId, approval: { answeredByPersonId: otherResident } });
        expect(res.status).toBe(409);
        expect(res.body).toEqual({
          code: 'rejected',
          message: 'La UF rechazó esta visita. Solo un supervisor puede autorizar el ingreso, con motivo escrito.',
        });
      });

      test('tampoco cambiando el documento si el nombre es el mismo', async () => {
        const res = await enter('guardA', {
          visitor: { fullName: 'rolo  rechazado' },
          lotId,
          approval: { answeredByPersonId: otherResident },
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('rejected');
      });

      test('el guardia no puede pasar por alto el rechazo', async () => {
        const res = await enter('guardA', { visitor, lotId, override: { reason: 'Me insistió mucho' } });
        expect(res.status).toBe(403);
        expect(res.body.message).toBe('Solo un supervisor puede pasar por alto un rechazo.');
      });

      test('el rechazo de una UF no frena la visita a otra UF', async () => {
        const other = await freshLot();
        const res = await enter('guardA', {
          visitor,
          lotId: other.lotId,
          approval: { answeredByPersonId: other.ownerId },
        });
        expect(res.status).toBe(201);
      });

      test('el supervisor necesita escribir el motivo', async () => {
        const res = await enter('supervisorA', { visitor, lotId, override: { reason: ' ok ' } });
        expect(res.status).toBe(400);
      });

      test('el supervisor lo pasa por alto con motivo y queda asentado', async () => {
        const res = await enter('supervisorA', {
          visitor,
          lotId,
          override: { reason: 'El titular llamó a la guardia y pidió que lo dejen pasar' },
          confirmAlreadyInside: true,
        });
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
          basis: 'override',
          overrideReason: 'El titular llamó a la guardia y pidió que lo dejen pasar',
          approvedBy: null,
        });
        expect(await auditOf('movement.entry', res.body.id)).toEqual([
          { actor_user_id: users.supervisorA.id, detail: { lotId, category: 'visit', basis: 'override' } },
        ]);
      });
    });

    test('sin un rechazo vigente no hay nada que pasar por alto', async () => {
      const { lotId } = await freshLot();
      const res = await enter('supervisorA', {
        visitor: { fullName: 'Visita Común' },
        lotId,
        override: { reason: 'Quiero saltear la consulta' },
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('No hay un rechazo vigente para pasar por alto. Consultá a la UF.');
    });

    test('un rechazo de hace más de 12 horas ya no frena el ingreso', async () => {
      const { lotId, ownerId } = await freshLot();
      const shift = await sql(barrioA, 'select id from shifts where user_id = $1 and ended_at is null', [users.guardA.id]);
      await sql(
        barrioA,
        `insert into consultations (community_id, lot_id, visitor_name, outcome, answered_by_person_id, answered_by_name,
                                    shift_id, guard_user_id, created_at)
         values ($1, $2, 'Visita de Ayer', 'rejected', $3, 'Titular', $4, $5, now() - interval '13 hours') returning id`,
        [barrioA, lotId, ownerId, shift[0].id, users.guardA.id],
      );
      const res = await enter('guardA', {
        visitor: { fullName: 'Visita de Ayer' },
        lotId,
        approval: { answeredByPersonId: ownerId },
      });
      expect(res.status).toBe(201);
    });

    test('un rechazo dura las horas que eligió el barrio', async () => {
      const { lotId, ownerId } = await freshLot();
      const shift = await sql(barrioA, 'select id from shifts where user_id = $1 and ended_at is null', [users.guardA.id]);
      await sql(
        barrioA,
        `insert into consultations (community_id, lot_id, visitor_name, outcome, answered_by_person_id, answered_by_name,
                                    shift_id, guard_user_id, created_at)
         values ($1, $2, 'Visita de la Tarde', 'rejected', $3, 'Titular', $4, $5, now() - interval '3 hours') returning id`,
        [barrioA, lotId, ownerId, shift[0].id, users.guardA.id],
      );
      const attempt = () =>
        enter('guardA', { visitor: { fullName: 'Visita de la Tarde' }, lotId, approval: { answeredByPersonId: ownerId } });
      // Con las 12 horas de fábrica, un rechazo de hace 3 horas frena.
      expect((await attempt()).status).toBe(409);
      await db.query(`update communities set settings = settings || '{"rejectionHours": 2}' where id = $1`, [barrioA]);
      try {
        expect((await attempt()).status).toBe(201);
      } finally {
        await db.query(`update communities set settings = settings - 'rejectionHours' where id = $1`, [barrioA]);
      }
    });
  });

  describe('egresos', () => {
    test('la salida de una visita cierra su ingreso', async () => {
      const visit = await visitorIn({ plate: 'AC456BD', companions: 1 });
      const res = await leave('guardA2', { entryId: visit.id });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        direction: 'exit',
        entryId: visit.id,
        category: 'visit',
        fullName: visit.fullName,
        documentNumber: visit.documentNumber,
        lotId: visit.lotId,
        plate: 'AC456BD',
        companions: 1,
        basis: null,
        method: 'manual',
        guardPostName: 'Puesto 2',
      });
      expect((await inside()).map((i) => i.entryId)).not.toContain(visit.id);
      expect(await auditOf('movement.exit', res.body.id)).toHaveLength(1);
    });

    test('un ingreso no puede tener dos salidas', async () => {
      const visit = await visitorIn();
      await leave('guardA', { entryId: visit.id }).expect(201);
      const again = await leave('guardA2', { entryId: visit.id });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese ingreso ya tiene registrada la salida.');
    });

    test('dos puestos que registran la misma salida a la vez dejan una sola', async () => {
      const visit = await visitorIn();
      const results = await Promise.all([leave('guardA', { entryId: visit.id }), leave('guardA2', { entryId: visit.id })]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    test('un ingreso que no existe, de otro barrio, o que en realidad es una salida responde 404', async () => {
      expect((await leave('guardA', { entryId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
      const visit = await visitorIn();
      const exit = await leave('guardA', { entryId: visit.id });
      const res = await leave('guardA', { entryId: exit.body.id });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El ingreso no existe en este barrio');
    });

    test('un residente puede salir sin ingreso previo', async () => {
      const res = await leave('guardA', { personId: beto, lotId: lot10, plate: anaPlate });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        direction: 'exit',
        category: 'resident',
        personId: beto,
        fullName: 'Beto Gómez',
        entryId: null,
        plate: anaPlate,
      });
    });

    test('quien no es residente vigente de la UF necesita un ingreso para registrar la salida', async () => {
      const res = await leave('guardA', { personId: emi, lotId: lot20 });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Solo un residente vigente de la UF puede salir sin un ingreso registrado.');
    });

    test('sin turno o sin permiso no se registran salidas', async () => {
      const visit = await visitorIn();
      const noShift = await leave('guardA3', { entryId: visit.id });
      expect(noShift.status).toBe(409);
      expect(noShift.body.code).toBe('no_shift');
      expect((await leave('adminA', { entryId: visit.id })).status).toBe(403);
    });
  });

  describe('adentro ahora', () => {
    test('lista a las visitas sin salida, no a los residentes', async () => {
      const visit = await visitorIn({ plate: 'AD789BE', companions: 3 });
      const { lotId, ownerId } = await freshLot();
      const resident = await enter('guardA', { personId: ownerId, lotId });
      const now = await inside();
      expect(now).toContainEqual({
        entryId: visit.id,
        fullName: visit.fullName,
        documentNumber: visit.documentNumber,
        category: 'visit',
        lotId: visit.lotId,
        lotCode: expect.any(String),
        plate: 'AD789BE',
        vehicle: null,
        companions: 3,
        since: expect.any(String),
        minutesInside: 0,
        maxStayMinutes: null,
        overdue: false,
        curfewAt: null,
        pastCurfew: false,
        minutesPastCurfew: null,
        hasPhoto: false,
        ridesWithPlate: null,
      });
      expect(now.map((i) => i.entryId)).not.toContain(resident.body.id);
    });

    test('las permanencias excedidas van primero', async () => {
      const { lotId } = await freshLot();
      const shift = await sql(barrioA, 'select id from shifts where user_id = $1 and ended_at is null', [users.guardA.id]);
      const consultation = await sql(barrioA, "select id from consultations where outcome = 'approved' limit 1", []);
      const late = await sql(
        barrioA,
        `with nuevo as (select gen_random_uuid() as id)
         insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                                method, category, full_name, lot_id, basis, consultation_id, max_stay_minutes)
         select id, id, $1, 'entry', now() - interval '95 minutes', $2, $3, $4, 'manual', 'delivery', 'Repartidor Demorado',
                $5, 'consultation', $6, 60 from nuevo returning id`,
        [barrioA, shift[0].id, post1, users.guardA.id, lotId, consultation[0].id],
      );
      await visitorIn();
      const now = (await inside('adminA')) as unknown as { entryId: string; overdue: boolean; minutesInside: number }[];
      expect(now[0]).toMatchObject({ entryId: late[0].id, overdue: true, minutesInside: 95 });
      expect(now.slice(1).every((i) => !i.overdue)).toBe(true);
    });

    test.each(['ownerA', 'guardB'])('%s no puede ver quién está adentro', async (who) => {
      expect((await api().get(`${base()}/movements/inside`).set(as(who))).status).toBe(403);
    });

    test('desde otro barrio no se ve a nadie de este', async () => {
      const res = await api().get(`${base(barrioB)}/movements/inside`).set(as('guardB'));
      expect(res.body).toEqual([]);
    });
  });

  describe('movimientos del turno y del día', () => {
    test('el guardia ve lo que pasó en todos los puestos desde que empezó su turno, lo más nuevo primero', async () => {
      const mine = await visitorIn({}, 'guardA');
      const theirs = await visitorIn({}, 'guardA2');
      const { movements } = await list('guardA');
      const ids = movements.map((m) => m.id);
      expect(ids.indexOf(theirs.id)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(theirs.id)).toBeLessThan(ids.indexOf(mine.id));
      expect(movements.find((m) => m.id === theirs.id)).toMatchObject({ guardPostName: 'Puesto 2' });
    });

    test('no ve lo anterior a su turno', async () => {
      const before = await visitorIn({}, 'guardA');
      await openShift('guardA3', post2).expect(201);
      const after = await visitorIn({}, 'guardA');
      const ids = (await list('guardA3')).movements.map((m) => m.id);
      expect(ids).toContain(after.id);
      expect(ids).not.toContain(before.id);
      expect((await closeShift('guardA3')).status).toBe(200);
    });

    test('sin turno abierto el guardia no ve movimientos', async () => {
      const res = await api().get(`${base()}/movements`).set(as('guardA3'));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('no_shift');
    });

    test('los rechazos del turno vienen aparte', async () => {
      const { lotId, ownerId } = await freshLot();
      const rejected = await reject('guardA2', { visitor: { fullName: 'Promotor' }, lotId, answeredByPersonId: ownerId });
      const { rejections } = await list('guardA');
      expect(rejections).toContainEqual(rejected.body);
    });

    test('la administración ve los movimientos de un día, sin necesidad de turno', async () => {
      const visit = await visitorIn();
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
      const todayList = await list('adminA');
      expect(todayList.movements.map((m) => m.id)).toContain(visit.id);
      const explicit = await list('adminA', `?date=${today}`);
      expect(explicit.movements.map((m) => m.id)).toContain(visit.id);
      const past = await list('adminA', '?date=2020-01-01');
      expect(past).toEqual({ movements: [], rejections: [], total: 0 });
    });

    test('el día se cuenta con la hora de Argentina', async () => {
      const { lotId } = await freshLot();
      const shift = await sql(barrioA, 'select id from shifts where user_id = $1 and ended_at is null', [users.guardA.id]);
      const insert = (at: string) =>
        sql(
          barrioA,
          `with nuevo as (select gen_random_uuid() as id)
           insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id,
                                  guard_user_id, method, category, full_name, lot_id, basis)
           select id, id, $1, 'entry', $6::timestamptz, $2, $3, $4, 'manual', 'resident', 'Vecino Trasnochado', $5,
                  'registry' from nuevo returning id`,
          [barrioA, shift[0].id, post1, users.guardA.id, lotId, at],
        );
      // 02:30 UTC del 11 de marzo de 2021 son las 23:30 del 10 de marzo en Argentina.
      const late = await insert('2021-03-11T02:30:00Z');
      const tenth = (await list('adminA', '?date=2021-03-10')).movements.map((m) => m.id);
      const eleventh = (await list('adminA', '?date=2021-03-11')).movements.map((m) => m.id);
      expect(tenth).toEqual([late[0].id]);
      expect(eleventh).toEqual([]);
    });

    test('se puede pedir solo lo último, y el total dice cuántos movimientos hay en realidad', async () => {
      const last = await visitorIn();
      const all = await list('guardA');
      const short = await list('guardA', '?limit=2');
      expect(short.movements.map((m) => m.id)).toEqual(all.movements.slice(0, 2).map((m) => m.id));
      expect(short.movements[0].id).toBe(last.id);
      expect(short.total).toBe(all.total);
      expect(all.total).toBe(all.movements.length);
      expect(all.total).toBeGreaterThan(2);
    });

    test.each(['0', '501', 'muchos', '2.5'])('un límite de %s responde 400', async (limit) => {
      expect((await api().get(`${base()}/movements?limit=${limit}`).set(as('guardA'))).status).toBe(400);
    });

    test('una fecha mal escrita responde 400', async () => {
      expect((await api().get(`${base()}/movements?date=ayer`).set(as('adminA'))).status).toBe(400);
    });

    test('el jefe de seguridad puede pedir un día aunque tenga turno abierto', async () => {
      const res = await api().get(`${base()}/movements?date=2020-01-01`).set(as('chiefA'));
      expect(res.status).toBe(200);
    });

    test('un guardia no puede pedir otro día', async () => {
      const res = await api().get(`${base()}/movements?date=2020-01-01`).set(as('guardA'));
      expect(res.status).toBe(403);
    });

    test.each(['ownerA', 'guardB'])('%s no puede ver los movimientos del barrio', async (who) => {
      expect((await api().get(`${base()}/movements`).set(as(who))).status).toBe(403);
    });

    test('un guardia de otro barrio no ve movimientos de este en el suyo', async () => {
      const res = await api().get(`${base(barrioB)}/movements`).set(as('guardB'));
      expect(res.body).toEqual({ movements: [], rejections: [], total: 0 });
    });
  });

  describe('correcciones', () => {
    test('un guardia no puede corregir', async () => {
      const visit = await visitorIn();
      const res = await correct('guardA', visit.id, { reason: 'Nombre mal escrito', changes: { fullName: 'Otro' } });
      expect(res.status).toBe(403);
    });

    test('la corrección es un registro nuevo que apunta al original y conserva la hora del hecho', async () => {
      const visit = await visitorIn({ plate: 'AE111AA' });
      const original = (await list('supervisorA')).movements.find((m) => m.id === visit.id)!;
      const res = await correct('supervisorA', visit.id, {
        reason: 'Nombre mal escrito',
        changes: { fullName: 'Nombre Correcto', plate: 'AE 222 AA', companions: 4 },
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        ...original,
        id: expect.any(String),
        fullName: 'Nombre Correcto',
        plate: 'AE222AA',
        companions: 4,
        correction: {
          correctsMovementId: visit.id,
          reason: 'Nombre mal escrito',
          by: 'Usuario de Prueba',
          at: expect.any(String),
        },
      });
      expect(res.body.id).not.toBe(visit.id);
      expect(res.body.originId).toBe(visit.id);

      const stored = await sql<{ full_name: string }>(barrioA, 'select full_name from movements where id = $1', [visit.id]);
      expect(stored).toEqual([{ full_name: visit.fullName }]);
      const ids = (await list('supervisorA')).movements.map((m) => m.id);
      expect(ids).toContain(res.body.id);
      expect(ids).not.toContain(visit.id);
      expect(await auditOf('movement.correct', res.body.id)).toEqual([
        { actor_user_id: users.supervisorA.id, detail: { correctsMovementId: visit.id, voided: false } },
      ]);
    });

    test('la persona corregida sigue adentro con los datos nuevos y puede salir', async () => {
      const visit = await visitorIn();
      const fixed = await correct('supervisorA', visit.id, { reason: 'Documento mal cargado', changes: { documentNumber: '20.333.444' } });
      const now = (await inside()) as unknown as { entryId: string; documentNumber: string }[];
      expect(now.filter((i) => [visit.id, fixed.body.id].includes(i.entryId))).toEqual([
        expect.objectContaining({ entryId: fixed.body.id, documentNumber: '20333444' }),
      ]);
      const exit = await leave('guardA', { entryId: fixed.body.id });
      expect(exit.status).toBe(201);
      expect(exit.body).toMatchObject({ entryId: fixed.body.id, documentNumber: '20333444' });
      expect((await inside()).map((i) => i.entryId)).not.toContain(fixed.body.id);
    });

    test('un movimiento ya corregido no se vuelve a corregir: se corrige la versión vigente', async () => {
      const visit = await visitorIn();
      const first = await correct('supervisorA', visit.id, { reason: 'Primera corrección', changes: { companions: 1 } });
      const stale = await correct('chiefA', visit.id, { reason: 'Segunda corrección', changes: { companions: 2 } });
      expect(stale.status).toBe(409);
      expect(stale.body.message).toBe('Ese movimiento ya fue corregido. Corregí la versión vigente.');
      const second = await correct('chiefA', first.body.id, { reason: 'Segunda corrección', changes: { companions: 2 } });
      expect(second.status).toBe(201);
      expect(second.body).toMatchObject({ originId: visit.id, companions: 2 });
    });

    test('anular un ingreso lo saca de adentro y queda a la vista como anulado', async () => {
      const visit = await visitorIn();
      const res = await correct('supervisorA', visit.id, { reason: 'Se cargó dos veces', void: true });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ voided: true, fullName: visit.fullName });
      expect((await inside()).map((i) => i.entryId)).not.toContain(visit.id);
      const listed = (await list('supervisorA')).movements.find((m) => m.id === res.body.id);
      expect(listed).toMatchObject({ voided: true });
    });

    test('un movimiento anulado ya no se corrige ni admite salida', async () => {
      const visit = await visitorIn();
      const voided = await correct('supervisorA', visit.id, { reason: 'Se cargó por error', void: true });
      const again = await correct('supervisorA', voided.body.id, { reason: 'Otra vez', changes: { companions: 1 } });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese movimiento está anulado.');
      const exit = await leave('guardA', { entryId: visit.id });
      expect(exit.status).toBe(409);
      expect(exit.body.message).toBe('Ese ingreso está anulado.');
    });

    test('un ingreso con salida no se anula sin anular antes la salida', async () => {
      const visit = await visitorIn();
      const exit = await leave('guardA', { entryId: visit.id });
      const res = await correct('supervisorA', visit.id, { reason: 'No era esta persona', void: true });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese ingreso ya tiene salida. Anulá primero la salida.');
      await correct('supervisorA', exit.body.id, { reason: 'Salida cargada por error', void: true }).expect(201);
      await correct('supervisorA', visit.id, { reason: 'No era esta persona', void: true }).expect(201);
    });

    test('anular una salida deja a la persona adentro otra vez y permite registrar la salida real', async () => {
      const visit = await visitorIn();
      const exit = await leave('guardA', { entryId: visit.id });
      await correct('supervisorA', exit.body.id, { reason: 'Salió otra persona', void: true }).expect(201);
      expect((await inside()).map((i) => i.entryId)).toContain(visit.id);
      await leave('guardA', { entryId: visit.id }).expect(201);
      expect((await inside()).map((i) => i.entryId)).not.toContain(visit.id);
    });

    test.each([
      ['sin motivo', { changes: { companions: 1 } }],
      ['con un motivo de menos de 5 letras', { reason: ' ok ', changes: { companions: 1 } }],
      ['sin cambios ni anulación', { reason: 'No cambia nada' }],
      ['con anulación y cambios a la vez', { reason: 'Las dos cosas', void: true, changes: { companions: 1 } }],
      ['con un dato inválido', { reason: 'Patente mal', changes: { plate: 'X' } }],
      ['con un dato que no se corrige', { reason: 'Cambio de UF', changes: { lotId: 'x' } }],
    ])('una corrección %s responde 400', async (_what, body) => {
      const visit = await visitorIn();
      expect((await correct('supervisorA', visit.id, body)).status).toBe(400);
    });

    test('una corrección que deja todo igual responde 400', async () => {
      const visit = await visitorIn();
      const res = await correct('supervisorA', visit.id, { reason: 'Sin cambios reales', changes: { fullName: visit.fullName } });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('La corrección no cambia ningún dato.');
    });

    test('un movimiento de otro barrio o que no existe responde 404', async () => {
      const res = await correct('supervisorA', '00000000-0000-4000-8000-000000000000', { reason: 'No existe', void: true });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El movimiento no existe en este barrio');
    });
  });
});
