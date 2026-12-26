import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { MOVEMENT_SELECT } from '../src/guard/guard-data';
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
 * Equipos del acceso: cámaras de patentes, terminales faciales y lectores de TAG de ZKTeco, Dahua y
 * Hikvision. El agente del barrio traduce lo que manda cada equipo y lo sube con la clave del
 * equipo; la API decide si la barrera se abre, registra el movimiento y deja la orden de apertura
 * para que el agente la busque. Lo que no puede decidir sola lo decide el guardia.
 */
describe('equipos del acceso', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf50: string;
  let uf51: string;
  let olgaId: string;
  let olgaDoc: string;
  let olgaCar: string;
  let post1: string;
  let post2: string;
  let postB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let seq = 0;
  const dni = () => String(33_000_000 + (Date.now() % 100_000) * 10 + (seq++ % 1000)).slice(0, 8);
  const letters = () => {
    const n = seq++;
    return String.fromCharCode(65 + (n % 26)) + String.fromCharCode(65 + (Math.floor(n / 26) % 26));
  };
  const plate = () => `${letters()}${String(100 + (seq++ % 900))}${letters()}`;

  type Body = Record<string, unknown>;
  const addDevice = (body: Body, who = 'support', barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/devices`)
      .set(as(who))
      .send(body);
  const device = async (over: Body = {}) => {
    const res = await addDevice({
      guardPostId: post1,
      name: 'Equipo ' + unique('e'),
      brand: 'hikvision',
      kind: 'plate_camera',
      direction: 'entry',
      ...over,
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; key: string };
  };
  const read = (key: string | null, value: string) => {
    const req = api().post('/device-agent/reads');
    return (key === null ? req : req.set('x-device-key', key)).send({ value });
  };
  const readOk = async (key: string, value: string) => {
    const res = await read(key, value);
    expect(res.status).toBe(201);
    return res.body as {
      decision: string;
      reason: string;
      fullName: string | null;
      lotCode: string | null;
      movementId: string | null;
    };
  };
  const commands = (key: string) => api().get('/device-agent/commands').set('x-device-key', key);
  const movement = async (id: string) => (await sql<Body>(barrioA, `${MOVEMENT_SELECT} where m.id = $1`, [id]))[0];
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string | null }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const person = async (fullName: string, lotId: string, kind: string, over: Body = {}) => {
    const [p] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number, user_id) values ($1, $2, $3, $4) returning id',
      [barrioA, fullName, over.documentNumber ?? dni(), over.userId ?? null],
    );
    await sql(
      barrioA,
      'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)',
      [barrioA, lotId, p.id, kind, over.validUntil ?? null],
    );
    return p.id;
  };
  const car = async (personId: string, lotId: string, plateNumber: string) =>
    (
      await sql(
        barrioA,
        'insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4) returning id',
        [barrioA, lotId, personId, plateNumber],
      )
    )[0].id;
  const movementsOf = (personOrName: string) =>
    sql<{ id: string; direction: string; method: string }>(
      barrioA,
      'select id, direction, method from movements where person_id::text = $1 or full_name = $1 order by created_at',
      [personOrName],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio con Barrera' });
    barrioB = await createCommunity(db);
    [{ id: uf50 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '50',
    ]);
    [{ id: uf51 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '51',
    ]);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guard2A: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    olgaDoc = dni();
    olgaId = await person('Olga Cincuenta', uf50, 'owner', { documentNumber: olgaDoc, userId: users.ownerA.id });
    olgaCar = await car(olgaId, uf50, 'AB123CD');
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [post1, post2] = await Promise.all(
      ['Puesto 1', 'Puesto 2'].map(
        async (name) =>
          (
            await sql(
              barrioA,
              'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
              [barrioA, gate, name],
            )
          )[0].id,
      ),
    );
    const gateB = await createGate(db, barrioB, 'Acceso B');
    [{ id: postB }] = await sql(
      barrioB,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioB, gateB, 'Puesto B'],
    );
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post1 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('alta de equipos', () => {
    test('soporte da de alta un equipo en un puesto y la clave se ve una sola vez', async () => {
      const res = await addDevice({
        guardPostId: post1,
        name: 'Cámara de patentes entrada',
        brand: 'dahua',
        kind: 'plate_camera',
        direction: 'entry',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        name: 'Cámara de patentes entrada',
        brand: 'dahua',
        kind: 'plate_camera',
        direction: 'entry',
        guardPostId: post1,
        guardPostName: 'Puesto 1',
        retiredAt: null,
      });
      expect(res.body.key).toMatch(/^sp\./);
      const list = await api().get(`${base()}/devices`).set(as('support')).expect(200);
      const listed = list.body.find((d: Body) => d.id === res.body.id);
      expect(listed).toMatchObject({ name: 'Cámara de patentes entrada' });
      expect(JSON.stringify(list.body)).not.toContain(res.body.key.split('.').at(-1));
      expect(listed).not.toHaveProperty('key');
      expect((await auditOf('device.create')).at(-1)?.detail).toMatchObject({ brand: 'dahua', kind: 'plate_camera' });
    });

    test('solo las marcas que trabajamos y un puesto del barrio', async () => {
      const bad = await addDevice({
        guardPostId: post1,
        name: 'Otra',
        brand: 'axis',
        kind: 'plate_camera',
        direction: 'entry',
      });
      expect(bad.status).toBe(400);
      const other = await addDevice({
        guardPostId: postB,
        name: 'Ajeno',
        brand: 'zkteco',
        kind: 'tag_reader',
        direction: 'entry',
      });
      expect(other.status).toBe(404);
      expect(other.body.message).toBe('El puesto no existe en este barrio');
    });

    test('solo soporte da de alta y configura equipos: ni la administración del barrio ni la guardia', async () => {
      const body = { guardPostId: post1, name: 'X', brand: 'zkteco', kind: 'tag_reader', direction: 'entry' };
      for (const who of ['adminA', 'guardA', 'chiefA', 'ownerA', 'adminB']) {
        expect((await addDevice(body, who)).status).toBe(403);
      }
      const d = await device();
      for (const action of ['new-key', 'retire', 'reactivate', 'connection', 'simulate']) {
        const res = await api()
          .post(`${base()}/devices/${d.id}/${action}`)
          .set(as('adminA'))
          .send({ value: 'AB123CD', host: '10.0.0.9' });
        expect(res.status).toBe(403);
      }
      for (const who of ['guardA', 'ownerA', 'adminB']) await api().get(`${base()}/devices`).set(as(who)).expect(403);
    });

    test('la administración y el jefe de seguridad ven los equipos, sin los datos de conexión', async () => {
      const d = await device({ host: '192.168.1.40', port: 80, username: 'admin', password: 'clave-del-equipo' });
      for (const who of ['adminA', 'chiefA']) {
        const list = await api().get(`${base()}/devices`).set(as(who)).expect(200);
        const listed = list.body.find((x: Body) => x.id === d.id);
        expect(listed).toMatchObject({ id: d.id, brand: 'hikvision' });
        expect(listed).not.toHaveProperty('connection');
        expect(JSON.stringify(list.body)).not.toContain('192.168.1.40');
      }
    });

    test('una clave nueva deja sin efecto la anterior', async () => {
      const d = await device();
      const res = await api().post(`${base()}/devices/${d.id}/new-key`).set(as('support')).expect(201);
      expect(res.body.key).not.toBe(d.key);
      expect((await read(d.key, 'AB123CD')).status).toBe(401);
      expect((await read(res.body.key, 'AB123CD')).status).toBe(201);
    });

    test('un equipo dado de baja no recibe lecturas, y se reactiva', async () => {
      const d = await device();
      await api().post(`${base()}/devices/${d.id}/retire`).set(as('support')).expect(201);
      expect((await read(d.key, 'AB123CD')).status).toBe(401);
      await api().post(`${base()}/devices/${d.id}/reactivate`).set(as('support')).expect(201);
      expect((await read(d.key, 'AB123CD')).status).toBe(201);
    });
  });

  describe('datos de conexión de cada equipo', () => {
    const connectionOf = async (id: string) =>
      (await api().get(`${base()}/devices`).set(as('support')).expect(200)).body.find((x: Body) => x.id === id)
        .connection;
    const configure = (id: string, body: Body, who = 'support') =>
      api().post(`${base()}/devices/${id}/connection`).set(as(who)).send(body);

    test('soporte carga IP, puerto, usuario, clave, modelo y número de serie; la clave no vuelve nunca', async () => {
      const res = await addDevice({
        guardPostId: post1,
        name: 'Facial gimnasio',
        brand: 'hikvision',
        kind: 'face_terminal',
        direction: 'entry',
        host: '192.168.1.50',
        port: 8000,
        username: 'admin',
        password: 'Hik-Clave-1234',
        model: 'DS-K1T671M',
        serialNumber: 'FX1234567',
      });
      expect(res.status).toBe(201);
      expect(res.body.connection).toEqual({
        host: '192.168.1.50',
        port: 8000,
        username: 'admin',
        model: 'DS-K1T671M',
        serialNumber: 'FX1234567',
        hasPassword: true,
      });
      expect(JSON.stringify(res.body)).not.toContain('Hik-Clave-1234');
      const [stored] = await sql<{ password_sealed: Buffer }>(
        barrioA,
        'select password_sealed from devices where id = $1',
        [res.body.id],
      );
      expect(stored.password_sealed.toString('latin1')).not.toContain('Hik-Clave-1234');
      expect((await auditOf('device.create')).at(-1)?.detail).toMatchObject({
        host: '192.168.1.50',
        model: 'DS-K1T671M',
      });
      expect(JSON.stringify(await auditOf('device.create'))).not.toContain('Hik-Clave-1234');
    });

    test('se corrige la conexión: sin mandar la clave queda la de antes, y vacía se borra', async () => {
      const d = await device({ host: '10.0.0.5', username: 'admin', password: 'primera' });
      const res = await configure(d.id, { host: '10.0.0.6', port: 443, username: 'operador', model: 'ITC237' });
      expect(res.status).toBe(201);
      expect(res.body.connection).toEqual({
        host: '10.0.0.6',
        port: 443,
        username: 'operador',
        model: 'ITC237',
        serialNumber: null,
        hasPassword: true,
      });
      expect((await auditOf('device.configure')).at(-1)?.detail).toMatchObject({
        deviceId: d.id,
        host: '10.0.0.6',
        passwordChanged: false,
      });
      await configure(d.id, { host: '10.0.0.6', password: 'segunda' }).expect(201);
      expect((await auditOf('device.configure')).at(-1)?.detail).toMatchObject({ passwordChanged: true });
      await configure(d.id, { host: '10.0.0.6', password: '' }).expect(201);
      expect((await connectionOf(d.id)).hasPassword).toBe(false);
    });

    test('la IP o el nombre del equipo van sin http ni espacios, y el puerto de 1 a 65535', async () => {
      const d = await device();
      const bad = await configure(d.id, { host: 'http://10.0.0.5' });
      expect(bad.status).toBe(400);
      expect(bad.body.errors).toEqual([
        { field: 'host', message: 'Escribí la IP o el nombre del equipo, sin http:// ni espacios' },
      ]);
      expect((await configure(d.id, { host: '10.0.0.5', port: 70000 })).status).toBe(400);
      expect((await configure(d.id, { host: 'camara-acceso.local', port: 80 })).status).toBe(201);
    });

    test('el agente del barrio pide la configuración de su equipo con la clave del equipo', async () => {
      const d = await device({
        brand: 'zkteco',
        kind: 'face_terminal',
        host: '10.1.1.20',
        port: 4370,
        username: 'zk',
        password: 'Zk-1234',
        serialNumber: 'ZK-SN-9',
      });
      const res = await api().get('/device-agent/config').set('x-device-key', d.key).expect(200);
      expect(res.body).toMatchObject({
        id: d.id,
        brand: 'zkteco',
        kind: 'face_terminal',
        direction: 'entry',
        host: '10.1.1.20',
        port: 4370,
        username: 'zk',
        password: 'Zk-1234',
        serialNumber: 'ZK-SN-9',
      });
      expect(res.headers['cache-control']).toBe('no-store');
      await api().get('/device-agent/config').expect(401);
      await api().get('/device-agent/config').set('x-device-key', 'sp.otra.cosa').expect(401);
    });
  });

  describe('lo que sube el agente del barrio', () => {
    test('sin la clave del equipo, o con una inventada, no entra', async () => {
      const d = await device();
      expect((await read(null, 'AB123CD')).status).toBe(401);
      const [, community, id] = d.key.split('.');
      expect((await read(`sp.${community}.${id}.inventada`, 'AB123CD')).status).toBe(401);
      expect((await read('cualquier cosa', 'AB123CD')).status).toBe(401);
      expect((await commands('cualquier cosa')).status).toBe(401);
    });

    test('la patente de una residente vigente abre la barrera y registra el ingreso', async () => {
      const d = await device({ brand: 'hikvision' });
      const result = await readOk(d.key, 'ab-123 cd');
      expect(result).toMatchObject({
        decision: 'opened',
        fullName: 'Olga Cincuenta',
        lotCode: '50',
        reason: 'Residente de la UF 50',
      });
      expect(await movement(result.movementId!)).toMatchObject({
        direction: 'entry',
        method: 'plate',
        basis: 'registry',
        category: 'resident',
        plate: 'AB123CD',
        guardPostName: 'Puesto 1',
      });
      const orders = await commands(d.key).expect(200);
      expect(orders.body).toEqual([expect.objectContaining({ action: 'open', reason: 'Residente de la UF 50' })]);
      expect((await commands(d.key).expect(200)).body).toEqual([]);
      expect((await auditOf('movement.entry')).at(-1)).toMatchObject({
        actor_user_id: null,
        detail: expect.objectContaining({ deviceId: d.id, basis: 'registry' }),
      });
    });

    test('una lectura repetida enseguida no registra otro ingreso', async () => {
      const lea = await person('Lea Repetida', uf50, 'cohabitant');
      const p = plate();
      await car(lea, uf50, p);
      const d = await device();
      expect((await readOk(d.key, p)).decision).toBe('opened');
      expect(await readOk(d.key, p)).toMatchObject({ decision: 'repeat', movementId: null });
      expect(await movementsOf(lea)).toHaveLength(1);
    });

    test('la patente de una invitación vigente abre con la invitación', async () => {
      const p = plate();
      const invitation = await api()
        .post(`${base()}/lots/${uf50}/authorizations`)
        .set(as('ownerA'))
        .send({ kind: 'single', guestName: 'Ines Invitada', guestDocument: dni(), plate: p, date: today })
        .expect(201);
      const d = await device();
      const result = await readOk(d.key, p);
      expect(result).toMatchObject({
        decision: 'opened',
        fullName: 'Ines Invitada',
        reason: 'Invitación de Olga Cincuenta',
      });
      expect(await movement(result.movementId!)).toMatchObject({
        basis: 'authorization',
        authorizationId: invitation.body.id,
        method: 'plate',
      });
    });

    test('si el barrio pide seguro al día, el proveedor sin seguro no abre solo: decide el guardia', async () => {
      const providerId = await person('Pablo Proveedor', uf50, 'provider');
      const p = plate();
      await car(providerId, uf50, p);
      await db.query(
        "update communities set settings = settings || '{\"requireInsurance\": true}'::jsonb where id = $1",
        [barrioA],
      );
      try {
        const d = await device();
        const result = await readOk(d.key, p);
        expect(result).toMatchObject({ decision: 'guard', movementId: null });
        expect((await commands(d.key).expect(200)).body).toEqual([]);
      } finally {
        await db.query("update communities set settings = settings - 'requireInsurance' where id = $1", [barrioA]);
      }
    });

    test('una patente que no figura no abre: el guardia decide desde el puesto', async () => {
      const d = await device();
      const p = plate();
      const result = await readOk(d.key, p);
      expect(result).toMatchObject({ decision: 'guard', movementId: null, fullName: null });
      expect(result.reason).toBe('No figura en el padrón ni tiene invitación: decidí desde el puesto.');
      expect((await commands(d.key).expect(200)).body).toEqual([]);
      const reads = await api().get(`${base()}/guard/device-reads`).set(as('guardA')).expect(200);
      expect(reads.body[0]).toMatchObject({ value: p, decision: 'guard', deviceName: expect.any(String) });
    });

    test('la patente de quien ya no vive en la UF no abre', async () => {
      const vito = await person('Vito Vencido', uf51, 'tenant', { validUntil: '2020-01-31' });
      const p = plate();
      await car(vito, uf51, p);
      const d = await device();
      expect((await readOk(d.key, p)).decision).toBe('guard');
      expect(await movementsOf(vito)).toEqual([]);
    });

    test('una patente bloqueada no abre y el intento queda en la auditoría', async () => {
      const p = plate();
      await api()
        .post(`${base()}/blocks`)
        .set(as('chiefA'))
        .send({ fullName: 'Auto Bloqueado', plate: p, reason: 'Atropelló la barrera' })
        .expect(201);
      const d = await device();
      const result = await readOk(d.key, p);
      expect(result).toMatchObject({
        decision: 'refused',
        reason: 'Tiene prohibido el ingreso: Atropelló la barrera.',
      });
      expect((await auditOf('block.hit')).at(-1)?.detail).toMatchObject({ deviceId: d.id });
      expect((await commands(d.key).expect(200)).body).toEqual([]);
    });

    test('sin un guardia de turno en el puesto la barrera no se abre sola', async () => {
      const d = await device({ guardPostId: post2 });
      const result = await readOk(d.key, 'AB123CD');
      expect(result).toMatchObject({ decision: 'no_shift', movementId: null });
      expect(result.reason).toBe('No hay un guardia de turno en este puesto: la barrera no se abre sola.');
    });

    test('a la salida, la patente cierra la estadía de la visita y la del residente', async () => {
      const p = plate();
      await api()
        .post(`${base()}/lots/${uf50}/authorizations`)
        .set(as('ownerA'))
        .send({ kind: 'single', guestName: 'Sara Sale', guestDocument: dni(), plate: p, date: today })
        .expect(201);
      const entry = await device();
      const exit = await device({ direction: 'exit' });
      const entered = await readOk(entry.key, p);
      const left = await readOk(exit.key, p);
      expect(left).toMatchObject({ decision: 'opened', fullName: 'Sara Sale' });
      expect(await movement(left.movementId!)).toMatchObject({ direction: 'exit', method: 'plate' });
      const [{ entry_origin_id }] = await sql<{ entry_origin_id: string }>(
        barrioA,
        'select entry_origin_id from movements where id = $1',
        [left.movementId],
      );
      expect(entry_origin_id).toBe(entered.movementId);

      const resident = await readOk(exit.key, 'AB123CD');
      expect(resident).toMatchObject({ decision: 'opened', fullName: 'Olga Cincuenta' });
      expect(await movement(resident.movementId!)).toMatchObject({ direction: 'exit', category: 'resident' });
    });

    test('a la salida, una patente que no figura adentro avisa al puesto', async () => {
      const exit = await device({ direction: 'exit' });
      expect((await readOk(exit.key, plate())).decision).toBe('guard');
    });

    test('el lector de TAG reconoce el vehículo al que la administración le asignó el TAG', async () => {
      const tag = `E200${String(Date.now()).slice(-8)}`;
      const added = await api()
        .post(`${base()}/vehicles/${olgaCar}/tags`)
        .set(as('adminA'))
        .send({ tagNumber: tag.toLowerCase() });
      expect(added.status).toBe(201);
      expect(added.body).toMatchObject({ tagNumber: tag, plate: 'AB123CD', fullName: 'Olga Cincuenta', lotCode: '50' });
      const again = await api().post(`${base()}/vehicles/${olgaCar}/tags`).set(as('adminA')).send({ tagNumber: tag });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese TAG ya está asignado a la patente AB123CD.');
      const reader = await device({ brand: 'zkteco', kind: 'tag_reader' });
      const result = await readOk(reader.key, tag);
      expect(result).toMatchObject({ decision: 'opened', fullName: 'Olga Cincuenta' });
      expect(await movement(result.movementId!)).toMatchObject({ method: 'tag', plate: 'AB123CD' });

      const list = await api().get(`${base()}/vehicle-tags`).set(as('adminA')).expect(200);
      const listed = list.body.find((t: Body) => t.tagNumber === tag);
      await api().post(`${base()}/vehicle-tags/${listed.id}/remove`).set(as('adminA')).expect(201);
      // Otro lector, para que no cuente como la misma lectura repetida.
      const other = await device({ brand: 'zkteco', kind: 'tag_reader' });
      expect((await readOk(other.key, tag)).decision).toBe('guard');
      expect((await auditOf('vehicle_tag.remove')).length).toBeGreaterThan(0);
      for (const who of ['guardA', 'ownerA']) {
        await api().post(`${base()}/vehicles/${olgaCar}/tags`).set(as(who)).send({ tagNumber: 'E2009999' }).expect(403);
      }
    });

    test('los TAG los asigna la administración; el jefe de seguridad y la guardia no', async () => {
      const body = { tagNumber: 'BEEF01', plate: 'AB123CD' };
      for (const who of ['chiefA', 'guardA', 'ownerA']) {
        expect((await api().post(`${base()}/vehicle-tags`).set(as(who)).send(body)).status).toBe(403);
        expect((await api().get(`${base()}/vehicle-tags`).set(as(who))).status).toBe(403);
      }
    });

    test('desde la pantalla de equipos el TAG se asigna por la patente', async () => {
      const p = plate();
      await car(olgaId, uf50, p);
      const tag = `E201${String(Date.now()).slice(-8)}`;
      const res = await api()
        .post(`${base()}/vehicle-tags`)
        .set(as('adminA'))
        .send({ plate: p.toLowerCase(), tagNumber: tag });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ plate: p, tagNumber: tag, fullName: 'Olga Cincuenta' });
      const none = await api()
        .post(`${base()}/vehicle-tags`)
        .set(as('adminA'))
        .send({ plate: 'QQ000QQ', tagNumber: 'ABCD01' });
      expect(none.status).toBe(404);
      expect(none.body.message).toBe('Ninguna UF tiene un vehículo con la patente QQ000QQ.');
      await api().post(`${base()}/vehicle-tags`).set(as('guardA')).send({ plate: p, tagNumber: 'ABCD03' }).expect(403);
    });

    test('el terminal facial reconoce a la persona por su documento', async () => {
      const face = await device({ brand: 'zkteco', kind: 'face_terminal' });
      const result = await readOk(face.key, olgaDoc);
      expect(result).toMatchObject({ decision: 'opened', fullName: 'Olga Cincuenta' });
      expect(await movement(result.movementId!)).toMatchObject({ method: 'face', basis: 'registry' });
      expect((await readOk(face.key, dni())).decision).toBe('guard');
    });

    test('lo que lee cada equipo queda guardado y no se modifica', async () => {
      const d = await device();
      await readOk(d.key, plate());
      const attempt = sql(barrioA, 'update device_reads set decision = $1 where device_id = $2', ['opened', d.id]);
      await expect(attempt).rejects.toThrow();
    });
  });

  describe('desde el puesto', () => {
    test('el guardia de turno abre la barrera a mano con motivo, y queda en la auditoría', async () => {
      const d = await device();
      const res = await api().post(`${base()}/devices/${d.id}/open`).set(as('guardA')).send({ reason: 'Ambulancia' });
      expect(res.status).toBe(201);
      expect((await commands(d.key).expect(200)).body).toEqual([
        expect.objectContaining({ action: 'open', reason: 'Ambulancia' }),
      ]);
      expect((await auditOf('device.open')).at(-1)).toMatchObject({
        actor_user_id: users.guardA.id,
        detail: expect.objectContaining({ deviceId: d.id, reason: 'Ambulancia' }),
      });
      expect((await api().post(`${base()}/devices/${d.id}/open`).set(as('guardA')).send({})).status).toBe(400);
    });

    test('sin turno en ese puesto no se abre, y el residente no abre', async () => {
      const d = await device({ guardPostId: post2 });
      const res = await api().post(`${base()}/devices/${d.id}/open`).set(as('guardA')).send({ reason: 'Prueba' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese equipo es de otro puesto: solo lo abre quien tiene turno ahí.');
      expect((await api().post(`${base()}/devices/${d.id}/open`).set(as('guard2A')).send({ reason: 'x' })).status).toBe(
        409,
      );
      expect((await api().post(`${base()}/devices/${d.id}/open`).set(as('ownerA')).send({ reason: 'x' })).status).toBe(
        403,
      );
    });

    test('el puesto ve las lecturas de sus equipos, la última primero, y los equipos para abrir', async () => {
      const d = await device({ name: 'Cámara salida' + unique('s'), direction: 'exit' });
      const first = plate();
      const second = plate();
      await readOk(d.key, first);
      await readOk(d.key, second);
      const reads = (await api().get(`${base()}/guard/device-reads`).set(as('guardA')).expect(200)).body as Body[];
      expect(reads.map((r) => r.value).slice(0, 2)).toEqual([second, first]);
      const other = await device({ guardPostId: post2 });
      await readOk(other.key, 'ZZ999ZZ');
      const again = (await api().get(`${base()}/guard/device-reads`).set(as('guardA')).expect(200)).body as Body[];
      expect(again.map((r) => r.value)).not.toContain('ZZ999ZZ');
      const devices = (await api().get(`${base()}/guard/devices`).set(as('guardA')).expect(200)).body as Body[];
      expect(devices.map((x) => x.id)).toContain(d.id);
      expect(devices.map((x) => x.id)).not.toContain(other.id);
      expect((await api().get(`${base()}/guard/device-reads`).set(as('guard2A'))).status).toBe(409);
      expect((await api().get(`${base()}/guard/device-reads`).set(as('adminA'))).status).toBe(403);
    });
  });

  describe('simulador', () => {
    test('soporte simula una lectura en un equipo y decide igual que con el equipo real', async () => {
      const d = await device();
      const res = await api().post(`${base()}/devices/${d.id}/simulate`).set(as('support')).send({ value: 'AB123CD' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ decision: 'opened', fullName: 'Olga Cincuenta' });
      expect((await auditOf('device.simulate')).at(-1)?.detail).toMatchObject({ deviceId: d.id, value: 'AB123CD' });
      expect(
        (await api().post(`${base()}/devices/${d.id}/simulate`).set(as('guardA')).send({ value: 'X' })).status,
      ).toBe(403);
    });
  });
});
