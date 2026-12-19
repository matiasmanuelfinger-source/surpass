import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

/** JPEG mínimo: alcanza con el encabezado y el cierre para que la API lo tome como foto. */
const jpeg = (mark: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, mark, 0xff, 0xd9]);
const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

describe('libro de novedades y traspaso de turno', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  let post1: string;
  let post2: string;
  let post3: string;
  let postB: string;
  let shiftA: string;
  const today = localToday();

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  const write = (who: string, body: Body, barrio = barrioA) => api().post(`${base(barrio)}/logbook/entries`).set(as(who)).send(body);
  const written = async (who: string, body: Body = { body: 'Recorrida sin novedades.' }) => {
    const res = await write(who, body);
    expect(res.status).toBe(201);
    return res.body as Body & { id: string };
  };
  const book = (who: string, query: Record<string, string> = {}, barrio = barrioA) =>
    api().get(`${base(barrio)}/logbook/entries`).query(query).set(as(who));
  const idsOf = (res: { body: { entries: { id: string }[] } }) => res.body.entries.map((e) => e.id);
  const photoAt = (who: string, entryId: string, position: number, barrio = barrioA) =>
    api().get(`${base(barrio)}/logbook/entries/${entryId}/photos/${position}`).set(as(who)).buffer(true);
  const openShift = (who: string, guardPostId: string, barrio = barrioA) =>
    api().post(`${base(barrio)}/shifts`).set(as(who)).send({ guardPostId });
  /** Cerrar el turno cierra también esa sesión: para seguir, el guardia vuelve a ingresar. */
  const closeShift = async (who: string, body?: Body) => {
    const req = api().post(`${base()}/shifts/current/close`).set(as(who));
    const res = await (body === undefined ? req : req.send(body));
    if (res.status === 200) tokens[who] = await login(app, users[who]);
    return res;
  };
  const handover = (who: string) => api().get(`${base()}/shifts/current/handover`).set(as(who));
  const readHandover = (who: string) => api().post(`${base()}/shifts/current/handover/read`).set(as(who));

  /** Novedad cargada directo en la base, para ponerle una fecha pasada. */
  const stored = async (createdAt: Date, body = 'Novedad vieja') =>
    (
      await sql(
        barrioA,
        `insert into logbook_entries (community_id, shift_id, guard_post_id, author_user_id, author_name, kind, body, created_at)
         values ($1, $2, $3, $4, 'Guardia Anterior', 'general', $5, $6) returning id`,
        [barrioA, shiftA, post1, users.guardA.id, body, createdAt],
      )
    )[0].id;
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

  const auditOf = async (action: string, entityId: string) =>
    sql<{ actor_user_id: string | null; detail: Record<string, unknown> }>(
      barrioA,
      'select actor_user_id, detail from audit_log where action = $1 and entity_id = $2',
      [action, entityId],
    );

  /** Un guardia nuevo en el barrio A, con su nombre, listo para tomar un puesto. */
  const newGuard = async (name: string, fullName: string) => {
    users[name] = await createUser(db, { role: 'guard', communityId: barrioA });
    await db.query('update users set full_name = $2 where id = $1', [users[name].id, fullName]);
    tokens[name] = await login(app, users[name]);
  };
  /** Puesto nuevo, para que el traspaso de una prueba no dependa de las demás. */
  const newPost = async (name: string) =>
    (await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [barrioA, gateA, name]))[0].id;
  let gateA: string;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio del Libro' });
    barrioB = await createCommunity(db);

    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardA2: await createUser(db, { role: 'guard', communityId: barrioA }),
      guardIdle: await createUser(db, { role: 'guard', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    await db.query('update users set full_name = $2 where id = $1', [users.guardA.id, 'Gabi Guardia']);
    await db.query('update users set full_name = $2 where id = $1', [users.guardA2.id, 'Hugo Guardia']);
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);

    gateA = await createGate(db, barrioA, 'Acceso principal');
    post1 = await newPost('Puesto 1');
    post2 = await newPost('Puesto 2');
    post3 = await newPost('Puesto 3');
    const gateB = await createGate(db, barrioB, 'Acceso B');
    postB = (
      await sql(barrioB, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [barrioB, gateB, 'Puesto B'])
    )[0].id;
    shiftA = (await openShift('guardA', post1).expect(201)).body.id;
    await openShift('guardA2', post2).expect(201);
    await openShift('supervisorA', post3).expect(201);
    await openShift('guardB', postB, barrioB).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('cargar una novedad', () => {
    test('queda con quién la escribió, en qué puesto y turno, y auditada', async () => {
      const res = await write('guardA', { kind: 'incident', body: '  Alarma perimetral en el sector norte. Se revisó y no había nadie.  ' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        kind: 'incident',
        body: 'Alarma perimetral en el sector norte. Se revisó y no había nadie.',
        createdAt: expect.any(String),
        authorName: 'Gabi Guardia',
        guardPostId: post1,
        guardPostName: 'Puesto 1',
        gateName: 'Acceso principal',
        shiftId: shiftA,
        photos: 0,
        handover: null,
      });
      const audit = await auditOf('logbook.create', res.body.id);
      expect(audit).toEqual([{ actor_user_id: users.guardA.id, detail: { kind: 'incident', photos: 0 } }]);
    });

    test('sin tipo es una novedad general', async () => {
      expect((await written('guardA')).kind).toBe('general');
      expect((await written('guardA', { kind: 'maintenance', body: 'La barrera 2 baja lento.' })).kind).toBe('maintenance');
    });

    test.each([
      ['sin texto', { body: '   ' }],
      ['sin el campo del texto', {}],
      ['de más de 2000 caracteres', { body: 'x'.repeat(2001) }],
      ['de un tipo que no existe', { body: 'Algo', kind: 'chisme' }],
      ['como nota de traspaso, que solo se deja al cerrar el turno', { body: 'Algo', kind: 'handover' }],
      ['con un campo que no existe', { body: 'Algo', authorName: 'Otro' }],
      ['con 4 fotos', { body: 'Algo', photos: [1, 2, 3, 4].map((n) => photoOf(jpeg(n))) }],
      ['con una foto que no es JPEG', { body: 'Algo', photos: [photoOf(Buffer.from('<svg onload="alert(1)"/>'))] }],
    ])('no se carga una novedad %s', async (_caso, body) => {
      const before = (await book('adminA')).body.total;
      expect((await write('guardA', body)).status).toBe(400);
      expect((await book('adminA')).body.total).toBe(before);
    });

    test('sin turno abierto no se escribe en el libro', async () => {
      const res = await write('guardIdle', { body: 'Algo' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('no_shift');
    });

    test.each(['adminA', 'staffA', 'ownerA', 'guardB'])('%s no escribe en el libro del barrio A', async (who) => {
      expect((await write(who, { body: 'Algo' })).status).toBe(403);
    });

    test('lleva hasta 3 fotos, que se ven en el orden en que se cargaron', async () => {
      const entry = await written('guardA', { body: 'Portón dañado', photos: [photoOf(jpeg(1)), photoOf(jpeg(2)), photoOf(jpeg(3))] });
      expect(entry.photos).toBe(3);
      expect((await auditOf('logbook.create', entry.id))[0].detail).toEqual({ kind: 'general', photos: 3 });
      for (const position of [1, 2, 3]) {
        const photo = await photoAt('guardA2', entry.id, position);
        expect(photo.status).toBe(200);
        expect(photo.headers['content-type']).toBe('image/jpeg');
        expect(photo.headers['cache-control']).toBe('private, no-store');
        expect(Buffer.compare(photo.body, jpeg(position))).toBe(0);
      }
      expect((await photoAt('guardA', entry.id, 4)).status).toBe(400);
    });

    test('si una foto no sirve, no queda la novedad a medias', async () => {
      const before = (await book('adminA')).body.total;
      const res = await write('guardA', { body: 'Con foto rota', photos: [photoOf(jpeg(1)), 'no es una foto'] });
      expect(res.status).toBe(400);
      expect((await book('adminA')).body.total).toBe(before);
    });
  });

  describe('leer el libro', () => {
    test('la guardia de turno ve las novedades de todos los puestos de las últimas 48 horas, lo más nuevo primero', async () => {
      const old = await stored(hoursAgo(49));
      const recent = await stored(hoursAgo(47));
      const mine = await written('guardA', { body: 'Del puesto 1' });
      const theirs = await written('guardA2', { body: 'Del puesto 2' });

      const res = await book('guardA').expect(200);
      const ids = idsOf(res);
      expect(ids.slice(0, 2)).toEqual([theirs.id, mine.id]);
      expect(ids).toContain(recent);
      expect(ids).not.toContain(old);
      expect(res.body.entries.find((e: Body) => e.id === theirs.id)).toMatchObject({ authorName: 'Hugo Guardia', guardPostName: 'Puesto 2' });
      expect(res.body.total).toBe(ids.length);
    });

    test('la guardia no pide otras fechas: su libro son las últimas 48 horas', async () => {
      const res = await book('guardA', { from: addDays(today, -10), to: today });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Desde el puesto se ven las novedades de las últimas 48 horas.');
    });

    test('un guardia sin turno abierto no lee el libro', async () => {
      const res = await book('guardIdle');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('no_shift');
    });

    test('la administración ve los últimos 7 días sin pedir fechas, y cualquier período si lo pide', async () => {
      const lastWeek = await stored(hoursAgo(24 * 5));
      const lastMonth = await stored(hoursAgo(24 * 20));
      const byDefault = idsOf(await book('adminA').expect(200));
      expect(byDefault).toContain(lastWeek);
      expect(byDefault).not.toContain(lastMonth);

      const wide = idsOf(await book('adminA', { from: addDays(today, -30), to: today }).expect(200));
      expect(wide).toEqual(expect.arrayContaining([lastWeek, lastMonth]));
      const narrow = idsOf(await book('adminA', { from: addDays(today, -30), to: addDays(today, -15) }).expect(200));
      expect(narrow).toContain(lastMonth);
      expect(narrow).not.toContain(lastWeek);
    });

    test.each(['staffA', 'chiefA'])('%s también ve el libro de todos los puestos, sin tener un turno', async (who) => {
      const entry = await written('guardA2');
      expect(idsOf(await book(who).expect(200))).toContain(entry.id);
    });

    test.each([
      ['una fecha mal escrita', { from: '18/12/2026', to: today }],
      ['solo el comienzo del período', { from: today }],
      ['un período al revés', { from: today, to: addDays(today, -1) }],
      ['un puesto que no es un identificador', { postId: 'puesto-1' }],
      ['un tipo que no existe', { kind: 'chisme' }],
    ])('rechaza %s', async (_caso, query) => {
      expect((await book('adminA', query as Record<string, string>)).status).toBe(400);
    });

    test('se filtra por puesto y por tipo', async () => {
      const incident = await written('guardA2', { kind: 'incident', body: 'Intento de ingreso sin autorización' });
      const general = await written('guardA2', { body: 'Cambio de linterna' });
      const elsewhere = await written('guardA', { kind: 'incident', body: 'Corte de luz' });

      const byPost = idsOf(await book('adminA', { postId: post2 }).expect(200));
      expect(byPost).toEqual(expect.arrayContaining([incident.id, general.id]));
      expect(byPost).not.toContain(elsewhere.id);

      const byKind = idsOf(await book('guardA', { kind: 'incident' }).expect(200));
      expect(byKind).toEqual(expect.arrayContaining([incident.id, elsewhere.id]));
      expect(byKind).not.toContain(general.id);

      expect(idsOf(await book('adminA', { postId: post2, kind: 'incident' }).expect(200))).toContain(incident.id);
      expect(idsOf(await book('adminA', { postId: post2, kind: 'maintenance' }).expect(200))).toEqual([]);
    });

    test('el libro trae los puestos del barrio, para elegir cuál mirar', async () => {
      const res = await book('adminA').expect(200);
      expect(res.body.posts.slice(0, 3)).toEqual([
        { id: post1, name: 'Puesto 1', gateName: 'Acceso principal' },
        { id: post2, name: 'Puesto 2', gateName: 'Acceso principal' },
        { id: post3, name: 'Puesto 3', gateName: 'Acceso principal' },
      ]);
      expect((await book('adminB', {}, barrioB).expect(200)).body.posts).toEqual([{ id: postB, name: 'Puesto B', gateName: 'Acceso B' }]);
    });

    test('el libro de un barrio no se ve desde otro', async () => {
      const entry = await written('guardA', { body: 'Solo del barrio A', photos: [photoOf(jpeg(7))] });
      expect((await book('ownerA')).status).toBe(403);
      expect((await book('guardB')).status).toBe(403);
      expect((await book('adminB')).status).toBe(403);
      expect(idsOf(await book('adminB', {}, barrioB).expect(200))).not.toContain(entry.id);
      expect((await photoAt('adminB', entry.id, 1, barrioB)).status).toBe(404);
      expect((await photoAt('ownerA', entry.id, 1)).status).toBe(403);
    });

    test('la foto de una novedad la ven la guardia de turno y la administración', async () => {
      const entry = await written('guardA', { body: 'Con foto', photos: [photoOf(jpeg(9))] });
      expect((await photoAt('adminA', entry.id, 1)).status).toBe(200);
      expect((await photoAt('guardA2', entry.id, 1)).status).toBe(200);
      expect((await photoAt('guardIdle', entry.id, 1)).status).toBe(409);
      expect((await photoAt('adminA', entry.id, 2)).status).toBe(404);
    });
  });

  describe('cerrar el turno con su libro', () => {
    test('la nota para el turno que sigue queda en el libro y el resumen cuenta las novedades', async () => {
      await newGuard('closer', 'Carla Cierre');
      const shift = (await openShift('closer', await newPost('Puesto de cierre')).expect(201)).body;
      await written('closer', { body: 'Primera' });
      await written('closer', { kind: 'maintenance', body: 'Segunda' });

      const closed = await closeShift('closer', { handoverNote: '  Queda pendiente la visita del electricista.  ' });
      expect(closed.status).toBe(200);
      expect(closed.body.summary).toMatchObject({ logbookEntries: 3 });

      const entries = (await book('adminA', { postId: shift.guardPostId }).expect(200)).body.entries;
      expect(entries[0]).toMatchObject({
        kind: 'handover',
        body: 'Queda pendiente la visita del electricista.',
        authorName: 'Carla Cierre',
        shiftId: shift.id,
        handover: { readBy: null, readAt: null },
      });
    });

    test('sin nota, o con una nota en blanco, no se agrega nada al libro', async () => {
      await newGuard('quiet', 'Quique Callado');
      const postId = await newPost('Puesto callado');
      await openShift('quiet', postId).expect(201);
      expect((await closeShift('quiet')).body.summary).toMatchObject({ logbookEntries: 0 });
      await openShift('quiet', postId).expect(201);
      expect((await closeShift('quiet', { handoverNote: '   ' })).body.summary).toMatchObject({ logbookEntries: 0 });
      expect((await book('adminA', { postId })).body.entries).toEqual([]);
    });

    test('una nota demasiado larga no cierra el turno', async () => {
      await newGuard('wordy', 'Vera Verborrágica');
      await openShift('wordy', await newPost('Puesto largo')).expect(201);
      expect((await closeShift('wordy', { handoverNote: 'x'.repeat(2001) })).status).toBe(400);
      expect((await api().get(`${base()}/shifts/current`).set(as('wordy'))).body.shift).not.toBeNull();
      expect((await closeShift('wordy', { otraCosa: true })).status).toBe(400);
    });
  });

  describe('traspaso de turno', () => {
    test('el primer turno de un puesto no recibe nada', async () => {
      await newGuard('first', 'Paula Primera');
      await openShift('first', await newPost('Puesto nuevo')).expect(201);
      const res = await handover('first').expect(200);
      expect(res.body).toEqual({ from: null, entries: [], readAt: null });
      const read = await readHandover('first');
      expect(read.status).toBe(409);
      expect(read.body.message).toBe('Este puesto no tiene un turno anterior.');
    });

    test('quien toma el puesto ve lo que dejó el turno anterior de ese puesto y deja constancia de que lo leyó', async () => {
      const postId = await newPost('Puesto del traspaso');
      const otherPost = await newPost('Puesto de al lado');
      await newGuard('outgoing', 'Sara Saliente');
      await newGuard('incoming', 'Enzo Entrante');
      await newGuard('neighbor', 'Vico Vecino');

      const previous = (await openShift('outgoing', postId).expect(201)).body;
      await openShift('neighbor', otherPost).expect(201);
      const first = await written('outgoing', { kind: 'maintenance', body: 'La cámara 3 quedó sin imagen.' });
      await written('neighbor', { body: 'Del puesto de al lado' });
      expect((await closeShift('outgoing', { handoverNote: 'Avisar a mantenimiento por la cámara.' })).status).toBe(200);

      const mine = (await openShift('incoming', postId).expect(201)).body;
      const res = await handover('incoming').expect(200);
      expect(res.body).toEqual({
        from: {
          shiftId: previous.id,
          guardName: 'Sara Saliente',
          guardPostName: 'Puesto del traspaso',
          startedAt: previous.startedAt,
          endedAt: expect.any(String),
        },
        entries: [
          expect.objectContaining({ id: first.id, kind: 'maintenance', body: 'La cámara 3 quedó sin imagen.' }),
          expect.objectContaining({ kind: 'handover', body: 'Avisar a mantenimiento por la cámara.', authorName: 'Sara Saliente' }),
        ],
        readAt: null,
      });

      const read = await readHandover('incoming');
      expect(read.status).toBe(200);
      expect(read.body.readAt).toEqual(expect.any(String));
      expect(read.body.from.shiftId).toBe(previous.id);
      expect(await auditOf('shift.handover_read', mine.id)).toEqual([
        { actor_user_id: users.incoming.id, detail: { fromShiftId: previous.id, entries: 2 } },
      ]);

      // Dejar constancia dos veces no cambia nada ni se audita de nuevo.
      const again = await readHandover('incoming').expect(200);
      expect(again.body.readAt).toBe(read.body.readAt);
      expect(await auditOf('shift.handover_read', mine.id)).toHaveLength(1);

      // La administración ve en el libro quién recibió la nota de traspaso y cuándo.
      const note = (await book('adminA', { postId, kind: 'handover' }).expect(200)).body.entries[0];
      expect(note.handover).toEqual({ readBy: 'Enzo Entrante', readAt: read.body.readAt });
    });

    test('si el turno anterior todavía no cerró, igual se ve lo que lleva escrito', async () => {
      const postId = await newPost('Puesto compartido');
      await newGuard('still', 'Tito Todavía');
      await newGuard('early', 'Tina Temprana');
      const previous = (await openShift('still', postId).expect(201)).body;
      const entry = await written('still', { body: 'Sigo acá hasta que llegue el relevo.' });
      await openShift('early', postId).expect(201);
      const res = await handover('early').expect(200);
      expect(res.body.from).toMatchObject({ shiftId: previous.id, guardName: 'Tito Todavía', endedAt: null });
      expect(res.body.entries.map((e: Body) => e.id)).toEqual([entry.id]);
    });

    test('la constancia queda atada al turno que se leyó, aunque después empiece otro en el puesto', async () => {
      const postId = await newPost('Puesto con tres turnos');
      await newGuard('one', 'Uma Uno');
      await newGuard('two', 'Dana Dos');
      await newGuard('three', 'Teo Tres');
      const first = (await openShift('one', postId).expect(201)).body;
      expect((await closeShift('one', { handoverNote: 'Nota del primero' })).status).toBe(200);
      await openShift('two', postId).expect(201);
      await readHandover('two').expect(200);
      await openShift('three', postId).expect(201);
      const res = await handover('two').expect(200);
      expect(res.body.from.shiftId).toBe(first.id);
      expect(res.body.entries.map((e: Body) => e.body)).toEqual(['Nota del primero']);
    });

    test('sin turno abierto no hay traspaso que mirar ni que firmar', async () => {
      for (const res of [await handover('guardIdle'), await readHandover('guardIdle')]) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('no_shift');
      }
    });

    test.each(['adminA', 'ownerA', 'guardB'])('%s no mira el traspaso de un puesto del barrio A', async (who) => {
      expect((await handover(who)).status).toBe(403);
      expect((await readHandover(who)).status).toBe(403);
    });
  });
});
