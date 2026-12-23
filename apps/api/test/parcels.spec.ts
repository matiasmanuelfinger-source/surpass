import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, ownerPool } from './helpers';

/**
 * Paquetería: la guardia de turno recibe un paquete para una UF, le avisa al vecino y registra
 * quién lo retiró (o que se devolvió, o que se cargó por error). El vecino ve en el portal lo que
 * lo espera en la guardia. Nada se edita ni se borra: el estado sale de cómo salió de la guardia.
 */
describe('paquetería', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let ufAlquilada: string;
  let ufDeB: string;
  let postId: string;
  let post2Id: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  type Body = Record<string, unknown>;
  type View = Body & { id: string; state: string };
  const receive = (who: string, body: Body, barrio = barrioA) =>
    api().post(`${base(barrio)}/parcels`).set(as(who)).send(body);
  const received = async (lotId: string, recipientName = 'Olga Titular', who = 'guardA', extra: Body = {}) => {
    const res = await receive(who, { lotId, recipientName, ...extra });
    expect(res.status).toBe(201);
    return res.body as View;
  };
  const handOff = (who: string, id: string, body: Body) =>
    api().post(`${base()}/parcels/${id}/hand-off`).set(as(who)).send(body);
  const waiting = async (who = 'guardA') => (await api().get(`${base()}/parcels`).set(as(who)).expect(200)).body as View[];
  const history = async (who: string) =>
    (await api().get(`${base()}/parcels?state=all`).set(as(who)).expect(200)).body as View[];
  const mine = async (who: string) => (await api().get(`${base()}/parcels/mine`).set(as(who)).expect(200)).body as View[];
  const clearWaiting = async () => {
    for (const p of await waiting()) await handOff('guardA', p.id, { outcome: 'picked_up', pickedUpBy: 'Quien sea' });
  };
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const resident = async (userId: string | null, fullName: string, lotId: string, kind: string, phone: string | null = null) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id, phone) values ($1, $2, $3, $4) returning id',
      [barrioA, fullName, userId, phone],
    );
    const [link] = await sql(
      barrioA,
      'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4) returning id',
      [barrioA, lotId, person.id, kind],
    );
    return link.id;
  };
  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const newPost = async (gate: string, name: string) =>
    (
      await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
        barrioA,
        gate,
        name,
      ])
    )[0].id;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Paquetes' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    ufDeB = await newLot('90', barrioB);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guard2A: await createUser(db, { role: 'guard', communityId: barrioA }),
      idleGuardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      cohabA: await createUser(db, { role: 'cohabitant', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      landlord: await createUser(db, { role: 'owner', communityId: barrioA }),
      tenant: await createUser(db, { role: 'tenant', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.cohabA.id, 'Coni Conviviente', uf10, 'cohabitant', '11 5555-2020');
    await resident(users.ownerA.id, 'Olga Titular', uf10, 'owner', '11 5555-1010');
    await resident(null, 'Nené sin teléfono', uf10, 'cohabitant');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
    await resident(users.landlord.id, 'Lola Locadora', ufAlquilada, 'owner', '11 5555-3030');
    await sql(
      barrioA,
      `with p as (insert into persons (community_id, full_name, user_id, phone)
                  values ($1, 'Tito Inquilino', $3, '11 5555-4040') returning id)
       insert into lot_links (community_id, lot_id, person_id, kind, valid_from, valid_until)
       select $1, $2, p.id, 'tenant', current_date - 30, current_date + 300 from p`,
      [barrioA, ufAlquilada, users.tenant.id],
    );
    const gate = await createGate(db, barrioA, 'Acceso principal');
    postId = await newPost(gate, 'Garita principal');
    post2Id = await newPost(gate, 'Garita de servicio');
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: postId }).expect(201);
    await api().post(`${base()}/shifts`).set(as('guard2A')).send({ guardPostId: post2Id }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('la guardia recibe', () => {
    afterEach(clearWaiting);

    test('el guardia de turno recibe un paquete para una UF y queda auditado', async () => {
      const parcel = await received(uf10, '  Olga Titular ', 'guardA', {
        carrier: ' Mercado Libre ',
        description: 'Caja mediana',
        pieces: 2,
      });
      expect(parcel).toMatchObject({
        lotId: uf10,
        lotCode: '10',
        recipientName: 'Olga Titular',
        carrier: 'Mercado Libre',
        description: 'Caja mediana',
        pieces: 2,
        state: 'waiting',
        guardPostName: 'Garita principal',
        receivedByName: 'Usuario de Prueba',
        handedAt: null,
        pickedUpBy: null,
      });
      expect(new Date(parcel.receivedAt as string).getTime()).toBeGreaterThan(Date.now() - 60_000);
      const audit = (await auditOf('parcel.receive')).find((a) => a.detail.parcelId === parcel.id);
      expect(audit).toMatchObject({ actor_user_id: users.guardA.id, detail: { parcelId: parcel.id, lotId: uf10 } });
    });

    test('sin empresa ni descripción vale igual, y por defecto es un bulto', async () => {
      const parcel = await received(uf11, 'Omar Once');
      expect(parcel).toMatchObject({ carrier: null, description: null, pieces: 1 });
    });

    test('para avisarle, el puesto recibe los teléfonos de los residentes de la UF, el titular primero', async () => {
      const parcel = await received(uf10);
      expect(parcel.contacts).toEqual([
        { fullName: 'Olga Titular', phone: '11 5555-1010' },
        { fullName: 'Coni Conviviente', phone: '11 5555-2020' },
      ]);
    });

    test('en una UF alquilada se avisa al inquilino, no al propietario', async () => {
      const parcel = await received(ufAlquilada, 'Tito Inquilino');
      expect(parcel.contacts).toEqual([{ fullName: 'Tito Inquilino', phone: '11 5555-4040' }]);
    });

    test('sin turno abierto no se recibe', async () => {
      const res = await receive('idleGuardA', { lotId: uf10, recipientName: 'Olga Titular' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Primero tomá un puesto para empezar tu turno.');
    });

    test('una UF que no es del barrio no existe', async () => {
      const res = await receive('guardA', { lotId: ufDeB, recipientName: 'Alguien' });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('La UF no existe en este barrio');
    });

    test.each([
      [{ recipientName: '   ' }, 'Escribí para quién es el paquete.'],
      [{ pieces: 0 }, null],
      [{ pieces: 21 }, null],
      [{ extra: 'campo' }, null],
    ])('rechaza datos inválidos: %j', async (change, message) => {
      const res = await receive('guardA', { lotId: uf10, recipientName: 'Olga Titular', ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test.each(['ownerA', 'adminA', 'staffA'])('%s no recibe paquetes', async (who) => {
      await receive(who, { lotId: uf10, recipientName: 'Olga Titular' }).expect(403);
    });

    test('la guardia de otro barrio no recibe en este', async () => {
      await receive('guardB', { lotId: uf10, recipientName: 'Olga Titular' }).expect(403);
    });
  });

  describe('en la guardia', () => {
    afterEach(clearWaiting);

    test('los guardias de todos los puestos ven lo que espera, el más viejo primero', async () => {
      const first = await received(uf10, 'Olga Titular', 'guardA');
      const second = await received(uf11, 'Omar Once', 'guard2A');
      const list = await waiting('guard2A');
      expect(list.map((p) => p.id)).toEqual([first.id, second.id]);
      expect(list[1]).toMatchObject({ guardPostName: 'Garita de servicio' });
    });

    test('el guardia sin turno también ve lo que espera', async () => {
      await received(uf10);
      expect(await waiting('idleGuardA')).toHaveLength(1);
    });

    test('el residente no ve la lista de la guardia', async () => {
      await api().get(`${base()}/parcels`).set(as('ownerA')).expect(403);
    });
  });

  describe('sale de la guardia', () => {
    afterEach(clearWaiting);

    test('el vecino lo retira: queda quién, cuándo y quién lo entregó, y deja de esperar', async () => {
      const parcel = await received(uf10);
      const res = await handOff('guard2A', parcel.id, { outcome: 'picked_up', pickedUpBy: '  Coni Conviviente ' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        id: parcel.id,
        state: 'picked_up',
        pickedUpBy: 'Coni Conviviente',
        handNote: null,
        handedByName: 'Usuario de Prueba',
      });
      expect(new Date(res.body.handedAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
      expect(await waiting()).toEqual([]);
      const audit = (await auditOf('parcel.hand_off')).find((a) => a.detail.parcelId === parcel.id);
      expect(audit).toMatchObject({
        actor_user_id: users.guard2A.id,
        detail: { parcelId: parcel.id, outcome: 'picked_up' },
      });
    });

    test('para entregarlo hay que decir quién lo retira', async () => {
      const parcel = await received(uf10);
      const res = await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: ' ' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Escribí quién lo retira.');
    });

    test.each(['returned', 'mistake'])('%s pide el motivo y queda anotado', async (outcome) => {
      const parcel = await received(uf10);
      const empty = await handOff('guardA', parcel.id, { outcome });
      expect(empty.status).toBe(400);
      expect(JSON.stringify(empty.body)).toContain('Escribí el motivo.');
      const res = await handOff('guardA', parcel.id, { outcome, note: 'Nadie lo retiró en 15 días' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: outcome, pickedUpBy: null, handNote: 'Nadie lo retiró en 15 días' });
    });

    test('un paquete sale una sola vez de la guardia', async () => {
      const parcel = await received(uf10);
      await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' }).expect(201);
      const again = await handOff('guard2A', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Coni Conviviente' });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese paquete ya salió de la guardia.');
    });

    test('sin turno abierto no se entrega', async () => {
      const parcel = await received(uf10);
      const res = await handOff('idleGuardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Primero tomá un puesto para empezar tu turno.');
    });

    test('un paquete que no existe en el barrio da 404', async () => {
      const res = await handOff('guardA', randomUUID(), {
        outcome: 'picked_up',
        pickedUpBy: 'Alguien',
      });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('El paquete no existe en este barrio.');
    });

    test('el residente no entrega paquetes', async () => {
      const parcel = await received(uf10);
      await handOff('ownerA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' }).expect(403);
    });

    test('los paquetes y sus salidas no se modifican ni se borran', async () => {
      const parcel = await received(uf10);
      await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' }).expect(201);
      await expect(sql(barrioA, "update parcels set recipient_name = 'Otro' where id = $1", [parcel.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from parcel_handoffs where parcel_id = $1', [parcel.id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from parcels where id = $1', [parcel.id])).rejects.toThrow();
    });
  });

  describe('el vecino en el portal', () => {
    afterEach(clearWaiting);

    test('ve lo que lo espera en la guardia y lo que retiró, sin los teléfonos de nadie', async () => {
      const old = await received(uf10, 'Olga Titular', 'guardA', { carrier: 'Andreani' });
      await handOff('guardA', old.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' }).expect(201);
      const pending = await received(uf10, 'Coni Conviviente', 'guard2A');
      await received(uf11, 'Omar Once');
      for (const who of ['ownerA', 'cohabA']) {
        const list = await mine(who);
        // Lo que espera va primero; lo que ya salió, después.
        expect(list[0]).toMatchObject({ id: pending.id, state: 'waiting' });
        expect(list.find((p) => p.id === old.id)).toMatchObject({ state: 'picked_up', carrier: 'Andreani' });
        expect(list.every((p) => p.lotCode === '10')).toBe(true);
        expect(list[0]).toMatchObject({ lotCode: '10', guardPostName: 'Garita de servicio' });
        expect(list[0]).not.toHaveProperty('contacts');
        expect(list[0]).not.toHaveProperty('receivedByName');
        expect(list[0]).not.toHaveProperty('handedByName');
      }
    });

    test('lo que salió de la guardia hace más de 30 días ya no se muestra', async () => {
      const parcel = await received(uf11, 'Omar Once');
      await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Omar Once' }).expect(201);
      expect((await mine('owner11')).map((p) => p.id)).toContain(parcel.id);
      // Se corre el reloj de la salida, como dueño del esquema y con el barrio en contexto.
      const owner = ownerPool();
      const client = await owner.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('app.community_id', $1, true)", [barrioA]);
        await client.query('alter table parcel_handoffs disable trigger parcel_handoffs_no_change');
        const moved = await client.query(
          "update parcel_handoffs set handed_at = now() - interval '31 days' where parcel_id = $1",
          [parcel.id],
        );
        expect(moved.rowCount).toBe(1);
        await client.query('alter table parcel_handoffs enable trigger parcel_handoffs_no_change');
        await client.query('commit');
      } finally {
        client.release();
        await owner.end();
      }
      expect((await mine('owner11')).map((p) => p.id)).not.toContain(parcel.id);
    });

    test('mientras la UF está alquilada, el inquilino ve sus paquetes y el propietario no', async () => {
      const parcel = await received(ufAlquilada, 'Tito Inquilino');
      expect((await mine('tenant')).map((p) => p.id)).toContain(parcel.id);
      expect(await mine('landlord')).toEqual([]);
    });

    test('la guardia no tiene la vista del vecino', async () => {
      await api().get(`${base()}/parcels/mine`).set(as('guardA')).expect(403);
    });
  });

  describe('historial', () => {
    afterEach(clearWaiting);

    test.each(['adminA', 'staffA', 'chiefA', 'guardA'])('%s ve el historial completo, lo último primero', async (who) => {
      const first = await received(uf10);
      await handOff('guardA', first.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' }).expect(201);
      const second = await received(uf11, 'Omar Once');
      const list = await history(who);
      expect(list.slice(0, 2).map((p) => [p.id, p.state])).toEqual([
        [second.id, 'waiting'],
        [first.id, 'picked_up'],
      ]);
    });

    test('un estado desconocido se rechaza', async () => {
      await api().get(`${base()}/parcels?state=perdido`).set(as('adminA')).expect(400);
    });
  });

  describe('foto del paquete', () => {
    afterEach(clearWaiting);
    const jpeg = (mark: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, mark, 0xff, 0xd9]);
    const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;
    const photoAt = (who: string, id: string, position: number, barrio = barrioA) =>
      api().get(`${base(barrio)}/parcels/${id}/photos/${position}`).set(as(who)).buffer(true);

    test('la guardia le saca hasta 3 fotos al recibirlo y las ve el vecino de la UF', async () => {
      const parcel = await received(uf10, 'Olga Titular', 'guardA', { photos: [photoOf(jpeg(1)), photoOf(jpeg(2))] });
      expect(parcel.photos).toBe(2);
      const second = await photoAt('guardA', parcel.id, 2).expect(200);
      expect(second.headers['content-type']).toBe('image/jpeg');
      expect(second.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(second.body as Buffer, jpeg(2))).toBe(0);
      await photoAt('ownerA', parcel.id, 1).expect(200);
      await photoAt('adminA', parcel.id, 1).expect(200);
      expect((await mine('ownerA')).find((p) => p.id === parcel.id)?.photos).toBe(2);
      const [audit] = (await auditOf('parcel.receive')).slice(-1);
      expect(audit.detail).toMatchObject({ parcelId: parcel.id, photos: 2 });
    });

    test('el vecino de otra UF no ve la foto, ni otro barrio', async () => {
      const parcel = await received(uf10, 'Olga Titular', 'guardA', { photos: [photoOf(jpeg(3))] });
      await photoAt('owner11', parcel.id, 1).expect(404);
      await photoAt('guardB', parcel.id, 1, barrioB).expect(404);
      await photoAt('guardA', parcel.id, 2).expect(404);
      await photoAt('guardA', parcel.id, 4).expect(400);
    });

    test('sin foto el paquete se recibe igual', async () => {
      expect((await received(uf11, 'Omar Once')).photos).toBe(0);
    });

    test('una foto que no es JPEG o más de 3 fotos no se aceptan', async () => {
      expect((await receive('guardA', { lotId: uf10, recipientName: 'Olga', photos: [photoOf(Buffer.from('hola'), 'image/png')] })).status).toBe(400);
      const four = [1, 2, 3, 4].map((n) => photoOf(jpeg(n)));
      expect((await receive('guardA', { lotId: uf10, recipientName: 'Olga', photos: four })).status).toBe(400);
      expect(await waiting()).toEqual([]);
    });
  });

  describe('el vecino autoriza a otro a retirarlo', () => {
    afterEach(clearWaiting);
    const authorize = (who: string, id: string, body: Body) =>
      api().post(`${base()}/parcels/${id}/pickup-authorizations`).set(as(who)).send(body);

    test('un residente de la UF dice quién lo retira y la guardia lo ve con su documento', async () => {
      const parcel = await received(uf10);
      const res = await authorize('cohabA', parcel.id, { name: '  Rita Vecina ', document: ' 30.111.222 ' }).expect(201);
      expect(res.body.pickupBy).toEqual({ name: 'Rita Vecina', document: '30.111.222', authorizedByName: 'Coni Conviviente' });
      expect((await waiting()).find((p) => p.id === parcel.id)?.pickupBy).toEqual(res.body.pickupBy);
      expect((await mine('ownerA')).find((p) => p.id === parcel.id)?.pickupBy).toEqual(res.body.pickupBy);
      const [audit] = (await auditOf('parcel.authorize_pickup')).slice(-1);
      expect(audit.detail).toEqual({ parcelId: parcel.id });
      expect(audit.actor_user_id).toBe(users.cohabA.id);
    });

    test('una autorización nueva reemplaza a la anterior, y el documento es opcional', async () => {
      const parcel = await received(uf10);
      await authorize('ownerA', parcel.id, { name: 'Rita Vecina', document: '30111222' }).expect(201);
      const res = await authorize('ownerA', parcel.id, { name: 'Pepe Primo' }).expect(201);
      expect(res.body.pickupBy).toEqual({ name: 'Pepe Primo', document: null, authorizedByName: 'Olga Titular' });
      expect((await waiting()).find((p) => p.id === parcel.id)?.pickupBy).toMatchObject({ name: 'Pepe Primo' });
    });

    test('sin autorización no hay a quién mostrar', async () => {
      const parcel = await received(uf11, 'Omar Once');
      expect((await waiting()).find((p) => p.id === parcel.id)?.pickupBy).toBeNull();
    });

    test('quien no es residente vigente de esa UF no autoriza', async () => {
      const parcel = await received(uf10);
      await authorize('owner11', parcel.id, { name: 'Alguien' }).expect(404);
      const rented = await received(ufAlquilada, 'Tito Inquilino');
      await authorize('landlord', rented.id, { name: 'Alguien' }).expect(404);
      await authorize('tenant', rented.id, { name: 'Amigo del inquilino' }).expect(201);
      await authorize('guardA', parcel.id, { name: 'Alguien' }).expect(403);
      await authorize('adminA', parcel.id, { name: 'Alguien' }).expect(403);
    });

    test('hace falta el nombre', async () => {
      const parcel = await received(uf10);
      const res = await authorize('ownerA', parcel.id, { name: '   ' }).expect(400);
      expect(res.body.errors).toEqual([{ field: 'name', message: 'Escribí quién lo va a retirar.' }]);
    });

    test('un paquete que ya salió de la guardia no se autoriza', async () => {
      const parcel = await received(uf10);
      await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' }).expect(201);
      const res = await authorize('ownerA', parcel.id, { name: 'Rita Vecina' }).expect(409);
      expect(res.body.message).toBe('Ese paquete ya salió de la guardia.');
    });
  });

  describe('firma de quien lo retira', () => {
    afterEach(clearWaiting);
    const jpeg = (mark: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, mark, 0xff, 0xd9]);
    const dataUrl = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;
    const signatureOf = (who: string, id: string, barrio = barrioA) =>
      api().get(`${base(barrio)}/parcels/${id}/signature`).set(as(who)).buffer(true);

    test('la guardia guarda la firma al entregarlo; la ven la guardia, quien ve todos y la UF', async () => {
      const parcel = await received(uf10);
      const res = await handOff('guardA', parcel.id, {
        outcome: 'picked_up',
        pickedUpBy: 'Olga Titular',
        signature: dataUrl(jpeg(9)),
      });
      expect(res.status).toBe(201);
      expect(res.body.signed).toBe(true);
      const read = await signatureOf('guardA', parcel.id).expect(200);
      expect(read.headers['content-type']).toBe('image/jpeg');
      expect(read.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(read.body as Buffer, jpeg(9))).toBe(0);
      await signatureOf('adminA', parcel.id).expect(200);
      await signatureOf('ownerA', parcel.id).expect(200);
      expect((await mine('ownerA')).find((p) => p.id === parcel.id)?.signed).toBe(true);
      const [audit] = (await auditOf('parcel.hand_off')).slice(-1);
      expect(audit.detail).toMatchObject({ parcelId: parcel.id, signed: true });
    });

    test('sin firma se entrega igual, y no hay firma para ver', async () => {
      const parcel = await received(uf10);
      const res = await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga Titular' });
      expect(res.body.signed).toBe(false);
      await signatureOf('guardA', parcel.id).expect(404);
    });

    test('una firma que no es JPEG no se acepta y el paquete sigue en la guardia', async () => {
      const parcel = await received(uf10);
      const res = await handOff('guardA', parcel.id, {
        outcome: 'picked_up',
        pickedUpBy: 'Olga Titular',
        signature: dataUrl(Buffer.from('hola'), 'image/png'),
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('La firma tiene que ser una imagen JPEG.');
      expect((await waiting()).map((p) => p.id)).toContain(parcel.id);
    });

    test('una devolución no lleva firma', async () => {
      const parcel = await received(uf10);
      await handOff('guardA', parcel.id, { outcome: 'returned', note: 'No es de acá', signature: dataUrl(jpeg(1)) }).expect(
        400,
      );
    });

    test('otra UF y otro barrio no la ven; no se borra', async () => {
      const parcel = await received(uf10);
      await handOff('guardA', parcel.id, { outcome: 'picked_up', pickedUpBy: 'Olga', signature: dataUrl(jpeg(2)) }).expect(
        201,
      );
      await signatureOf('owner11', parcel.id).expect(404);
      await signatureOf('guardB', parcel.id, barrioB).expect(404);
      await expect(
        sql(barrioA, 'delete from parcel_handoff_signatures where parcel_id = $1', [parcel.id]),
      ).rejects.toThrow();
    });
  });
});
