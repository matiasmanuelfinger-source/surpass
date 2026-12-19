import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, ownerPool, unique } from './helpers';

/**
 * Lista de bloqueo: la administración o el jefe de seguridad cargan a quien no puede entrar, y el
 * puesto no registra su ingreso aunque tenga invitación o vínculo con una UF. La salida nunca se
 * frena. Un bloqueo no se edita ni se borra: se levanta, con motivo.
 */
describe('lista de bloqueo', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(20_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);
  let plateSeq = 0;
  const newPlate = () => `BL${String(Date.now() % 1000).padStart(3, '0')}${'ABCDEFGHIJ'[plateSeq++ % 10]}${'KLMNOPQRST'[plateSeq % 10]}`;

  type Body = Record<string, unknown>;
  const block = (who: string, body: Body, barrio = barrioA) => api().post(`${base(barrio)}/blocks`).set(as(who)).send(body);
  const blocked = async (body: Body, who = 'chiefA') => {
    const res = await block(who, { reason: 'Robó en una obra', ...body });
    expect(res.status).toBe(201);
    return res.body as { id: string; state: string } & Body;
  };
  const lift = (who: string, id: string, body: Body = { reason: 'Lo pidió la comisión' }, barrio = barrioA) =>
    api().post(`${base(barrio)}/blocks/${id}/lift`).set(as(who)).send(body);
  const listOf = async (who = 'chiefA') => (await api().get(`${base()}/blocks`).set(as(who)).expect(200)).body as (Body & { id: string })[];
  const enter = (body: Body) => api().post(`${base()}/movements/entries`).set(as('guardA')).send(body);
  const visitor = (documentNumber: string | null, fullName = 'Visita ' + unique('v')) => ({ fullName, documentNumber });
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const newPerson = async (fullName: string, documentNumber: string | null = null, userId: string | null = null) =>
    (
      await sql(barrioA, 'insert into persons (community_id, full_name, document_number, user_id) values ($1, $2, $3, $4) returning id', [
        barrioA,
        fullName,
        documentNumber,
        userId,
      ])
    )[0].id;
  const link = (personId: string, kind = 'cohabitant') =>
    sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [barrioA, uf10, personId, kind]);

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Bloqueos' });
    barrioB = await createCommunity(db);
    uf10 = (await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrioA, '10']))[0].id;
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      chiefB: await createUser(db, { role: 'security_chief', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await link(await newPerson('Olga Titular', null, users.ownerA.id), 'owner');
    const gate = await createGate(db, barrioA, 'Acceso principal');
    const [post] = await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrioA,
      gate,
      'Puesto 1',
    ]);
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('cargar y levantar un bloqueo', () => {
    test('el jefe de seguridad bloquea por documento, con motivo, y queda auditado', async () => {
      const document = dni();
      const entry = await blocked({ fullName: '  Ramiro Prohibido ', documentNumber: `${document.slice(0, 2)}.${document.slice(2, 5)}.${document.slice(5)}` });
      expect(entry).toMatchObject({
        fullName: 'Ramiro Prohibido',
        documentNumber: document,
        plate: null,
        personId: null,
        reason: 'Robó en una obra',
        validUntil: null,
        state: 'active',
        createdByName: 'Usuario de Prueba',
      });
      expect((await listOf()).find((b) => b.id === entry.id)).toMatchObject({ state: 'active' });
      expect((await auditOf('block.create')).at(-1)).toMatchObject({
        actor_user_id: users.chiefA.id,
        detail: { blockId: entry.id },
      });
    });

    test('la administración también bloquea, por patente o por una persona del padrón', async () => {
      const plate = newPlate();
      expect((await blocked({ fullName: 'Camioneta blanca', plate: plate.toLowerCase() }, 'adminA')).plate).toBe(plate);
      const personId = await newPerson('Persona del Padrón', dni());
      expect((await blocked({ fullName: 'Persona del Padrón', personId }, 'adminA')).personId).toBe(personId);
    });

    test('sin documento, patente ni persona del padrón no hay a quién frenar', async () => {
      const res = await block('chiefA', { fullName: 'Solo Nombre', reason: 'Molestó' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Indicá el documento, la patente o la persona del padrón');
      await block('chiefA', { fullName: 'Sin Motivo', documentNumber: dni(), reason: '  ' }).expect(400);
      await block('chiefA', { fullName: 'Vencido', documentNumber: dni(), reason: 'x', validUntil: addDays(today, -1) }).expect(400);
    });

    test('una persona de otro barrio no se puede bloquear desde este', async () => {
      const [other] = await sql(barrioB, 'insert into persons (community_id, full_name) values ($1, $2) returning id', [
        barrioB,
        'De Otro Barrio',
      ]);
      await block('chiefA', { fullName: 'De Otro Barrio', personId: other.id, reason: 'x' }).expect(404);
    });

    test.each(['guardA', 'supervisorA', 'staffA', 'ownerA'])('%s no carga ni ve la lista', async (who) => {
      await block(who, { fullName: 'X', documentNumber: dni(), reason: 'x' }).expect(403);
      await api().get(`${base()}/blocks`).set(as(who)).expect(403);
    });

    test('se levanta con motivo, una sola vez, y deja de regir', async () => {
      const entry = await blocked({ fullName: 'Arrepentido', documentNumber: dni() });
      await lift('chiefA', entry.id, { reason: '  ' }).expect(400);
      const res = await lift('chiefA', entry.id).expect(201);
      expect(res.body).toMatchObject({ state: 'lifted', liftedByName: 'Usuario de Prueba', liftReason: 'Lo pidió la comisión' });
      await lift('adminA', entry.id).expect(409);
      expect((await auditOf('block.lift')).at(-1)?.detail).toMatchObject({ blockId: entry.id });
    });

    test('con fecha de fin pasada queda vencido', async () => {
      const entry = await blocked({ fullName: 'Por un mes', documentNumber: dni(), validUntil: addDays(today, 30) });
      expect(entry.state).toBe('active');
      const [old] = await sql(
        barrioA,
        `insert into block_list_entries (community_id, full_name, document_number, reason, valid_until, created_by, created_by_name)
         values ($1, 'Ya vencido', $2, 'x', $3, $4, 'Alguien') returning id`,
        [barrioA, dni(), addDays(today, -1), users.chiefA.id],
      );
      expect((await listOf()).find((b) => b.id === old.id)).toMatchObject({ state: 'expired' });
    });

    test('nadie de otro barrio ve ni levanta los bloqueos de este', async () => {
      const entry = await blocked({ fullName: 'Del Barrio A', documentNumber: dni() });
      await api().get(`${base()}/blocks`).set(as('chiefB')).expect(403);
      await lift('chiefB', entry.id, undefined, barrioB).expect(404);
      expect(((await api().get(`${base(barrioB)}/blocks`).set(as('chiefB')).expect(200)).body as Body[]).length).toBe(0);
    });

    test('en la base un bloqueo no se edita ni se borra', async () => {
      const entry = await blocked({ fullName: 'Intocable', documentNumber: dni() });
      await expect(sql(barrioA, "update block_list_entries set reason = 'otro' where id = $1", [entry.id])).rejects.toThrow();
      await expect(sql(barrioA, ['delete', 'from block_list_entries where id = $1'].join(' '), [entry.id])).rejects.toThrow();
      await expect(sql(barrioA, "update block_list_entries set reason = 'otro' where id = $1", [entry.id])).rejects.toThrow(
        /permission denied/,
      );
      // Ni el dueño del esquema, dentro del barrio: lo frena el disparador de solo agregado.
      const owner = ownerPool();
      const client = await owner.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('app.community_id', $1, true)", [barrioA]);
        await expect(client.query("update block_list_entries set reason = 'otro' where id = $1", [entry.id])).rejects.toThrow(
          /solo agregado/,
        );
      } finally {
        await client.query('rollback').catch(() => undefined);
        client.release();
        await owner.end();
      }
    });
  });

  describe('en el puesto', () => {
    test('el ingreso de una visita con documento bloqueado se frena y queda auditado', async () => {
      const document = dni();
      const entry = await blocked({ fullName: 'Visita Bloqueada', documentNumber: document });
      const res = await enter({ visitor: visitor(document, 'Visita Bloqueada'), lotId: uf10 });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'blocked',
        message: 'Esta persona tiene prohibido el ingreso al barrio: Robó en una obra. Avisale al jefe de seguridad.',
      });
      expect(await sql(barrioA, 'select id from movements where document_number = $1', [document])).toHaveLength(0);
      expect((await auditOf('block.hit')).at(-1)).toMatchObject({
        actor_user_id: users.guardA.id,
        // El reporte de rechazos muestra el documento de quien quiso entrar.
        detail: { blockId: entry.id, fullName: 'Visita Bloqueada', documentNumber: document },
      });
    });

    test('se frena aunque tenga vínculo con una UF, y entra cuando se levanta', async () => {
      const personId = await newPerson('Conviviente Bloqueado', dni());
      await link(personId);
      const entry = await blocked({ fullName: 'Conviviente Bloqueado', personId });
      expect((await enter({ personId, lotId: uf10 })).body.code).toBe('blocked');
      await lift('chiefA', entry.id).expect(201);
      await enter({ personId, lotId: uf10 }).expect(201);
    });

    test('se frena por la patente con la que llega', async () => {
      const plate = newPlate();
      await blocked({ fullName: 'Auto bloqueado', plate });
      const personId = await newPerson('Conductora', dni());
      await link(personId);
      expect((await enter({ personId, lotId: uf10, plate })).body.code).toBe('blocked');
    });

    test('se frena aunque tenga una invitación vigente', async () => {
      const document = dni();
      await blocked({ fullName: 'Invitado Bloqueado', documentNumber: document });
      const invitation = await api()
        .post(`${base()}/lots/${uf10}/authorizations`)
        .set(as('ownerA'))
        .send({ kind: 'single', guestName: 'Invitado Bloqueado', guestDocument: document, date: today })
        .expect(201);
      const res = await enter({ authorizationId: invitation.body.id, lotId: uf10, visitor: visitor(document, 'Invitado Bloqueado') });
      expect(res.body.code).toBe('blocked');
    });

    test('un bloqueo vencido no frena', async () => {
      const personId = await newPerson('Bloqueo Viejo', dni());
      await link(personId);
      await sql(
        barrioA,
        `insert into block_list_entries (community_id, person_id, full_name, reason, valid_until, created_by, created_by_name)
         values ($1, $2, 'Bloqueo Viejo', 'x', $3, $4, 'Alguien')`,
        [barrioA, personId, addDays(today, -1), users.chiefA.id],
      );
      await enter({ personId, lotId: uf10 }).expect(201);
    });

    test('la salida nunca se frena', async () => {
      const personId = await newPerson('Sale Igual', dni());
      await link(personId);
      const entry = await enter({ personId, lotId: uf10 }).expect(201);
      await blocked({ fullName: 'Sale Igual', personId });
      await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ entryId: entry.body.id }).expect(201);
    });

    test('tampoco se consulta a la UF por alguien bloqueado', async () => {
      const document = dni();
      await blocked({ fullName: 'Consulta Bloqueada', documentNumber: document });
      const res = await api()
        .post(`${base()}/consultation-requests`)
        .set(as('guardA'))
        .send({ visitor: visitor(document, 'Consulta Bloqueada'), lotId: uf10 });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('blocked');
    });

    test('la búsqueda del puesto muestra el bloqueo por documento, patente, nombre o ficha del padrón', async () => {
      const document = dni();
      const plate = newPlate();
      const byDocument = await blocked({ fullName: 'Buscado Por Documento', documentNumber: document });
      const byPlate = await blocked({ fullName: 'Buscado Por Patente', plate });
      const personId = await newPerson('Buscada Del Padrón', dni());
      const byPerson = await blocked({ fullName: 'Buscada Del Padrón', personId });
      const lookup = async (query: string) =>
        ((await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query }).expect(200)).body.blocks as Body[]).map(
          (b) => b.id,
        );
      expect(await lookup(document)).toContain(byDocument.id);
      expect(await lookup(plate)).toContain(byPlate.id);
      expect(await lookup('buscado por doc')).toContain(byDocument.id);
      expect(await lookup('Buscada Del')).toContain(byPerson.id);
      const shown = (await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query: document }).expect(200)).body.blocks[0];
      expect(shown).toEqual({
        id: byDocument.id,
        fullName: 'Buscado Por Documento',
        documentNumber: document,
        plate: null,
        reason: 'Robó en una obra',
        validUntil: null,
      });
      await lift('chiefA', byDocument.id).expect(201);
      expect(await lookup(document)).not.toContain(byDocument.id);
    });
  });
});
