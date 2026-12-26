import { INestApplication } from '@nestjs/common';
import request from 'supertest';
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
 * Relés de barrera: las barreras del barrio no tienen red, tienen una entrada de pulsador. Un relé
 * Shelly con red (Pro 1, Pro 2 o Pro 3, de uno a tres canales) se cablea a ese pulsador, uno por
 * barrera. Soporte lo da de alta en el puesto, le pone nombre a cada canal y dice qué canal abre la
 * barrera de cada cámara, facial o lector. La orden de abrir va al relé, con su canal, y el agente
 * del barrio le da el pulso.
 */
describe('relés de barrera', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf60: string;
  let post1: string;
  let post2: string;
  let postB: string;
  let vecinaPlate: string;
  let vecinaId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  type Body = Record<string, unknown>;
  /** Lo que dice la API cuando un dato no pasa la validación. */
  const errorsOf = (res: { body: { errors?: { message: string }[] } }) =>
    (res.body.errors ?? []).map((e) => e.message).join(' | ');

  const addDevice = (body: Body, who = 'support', barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/devices`)
      .set(as(who))
      .send(body);
  const relay = async (over: Body = {}) => {
    const res = await addDevice({
      guardPostId: post1,
      name: 'Relé ' + unique('r'),
      brand: 'shelly',
      kind: 'barrier_relay',
      model: 'Shelly Pro 3',
      channelNames: ['Entrada propietarios', 'Entrada visitas', 'Salida'],
      host: '192.168.1.40',
      ...over,
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; key: string; channelNames: string[] };
  };
  const camera = async (over: Body = {}) => {
    const res = await addDevice({
      guardPostId: post1,
      name: 'Cámara ' + unique('c'),
      brand: 'hikvision',
      kind: 'plate_camera',
      direction: 'entry',
      ...over,
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; key: string; relay: unknown };
  };
  const wire = (deviceId: string, body: Body, who = 'support') =>
    api()
      .post(`${base()}/devices/${deviceId}/relay`)
      .set(as(who))
      .send(body);
  const read = (key: string, value: string) => api().post('/device-agent/reads').set('x-device-key', key).send({ value });
  const commands = (key: string) => api().get('/device-agent/commands').set('x-device-key', key);
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown> }>(
      barrioA,
      'select detail from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio con Relés' });
    barrioB = await createCommunity(db);
    [{ id: uf60 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '60',
    ]);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const [vecina] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrioA, 'Vecina Sesenta', '30600600'],
    );
    vecinaId = vecina.id;
    await sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      uf60,
      vecina.id,
      'owner',
    ]);
    vecinaPlate = 'AC600SS';
    await sql(barrioA, 'insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4)', [
      barrioA,
      uf60,
      vecina.id,
      vecinaPlate,
    ]);
    const gate = await createGate(db, barrioA, 'Acceso de los relés');
    [post1, post2] = await Promise.all(
      ['Puesto relés 1', 'Puesto relés 2'].map(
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

  describe('alta del relé', () => {
    test('soporte da de alta un Shelly con un nombre por canal, sin sentido, y la clave se ve una vez', async () => {
      const res = await addDevice({
        guardPostId: post1,
        name: 'Shelly de la portería',
        brand: 'shelly',
        kind: 'barrier_relay',
        model: 'Shelly Pro 2',
        channelNames: ['Entrada propietarios', 'Salida'],
        host: '192.168.1.41',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        name: 'Shelly de la portería',
        brand: 'shelly',
        kind: 'barrier_relay',
        direction: null,
        channelNames: ['Entrada propietarios', 'Salida'],
        relay: null,
      });
      expect(res.body.key).toMatch(/^sp\./);
      expect((await auditOf('device.create')).at(-1)?.detail).toMatchObject({
        brand: 'shelly',
        kind: 'barrier_relay',
        channelNames: ['Entrada propietarios', 'Salida'],
      });
    });

    test('de uno a tres canales, cada uno con su nombre', async () => {
      const body = { guardPostId: post1, name: 'Relé', brand: 'shelly', kind: 'barrier_relay' };
      const none = await addDevice({ ...body, channelNames: [] });
      expect(none.status).toBe(400);
      expect(errorsOf(none)).toContain('Poné el nombre de cada barrera que maneja el relé, de una a tres');
      expect((await addDevice({ ...body, channelNames: ['A', 'B', 'C', 'D'] })).status).toBe(400);
      expect((await addDevice({ ...body, channelNames: ['A', '  '] })).status).toBe(400);
      expect((await addDevice({ ...body })).status).toBe(400);
    });

    test('un Shelly es siempre un relé y un relé es siempre un Shelly', async () => {
      const camaraShelly = await addDevice({
        guardPostId: post1,
        name: 'X',
        brand: 'shelly',
        kind: 'plate_camera',
        direction: 'entry',
      });
      expect(camaraShelly.status).toBe(400);
      expect(errorsOf(camaraShelly)).toContain('Shelly es solo para los relés de barrera');
      const releHik = await addDevice({
        guardPostId: post1,
        name: 'X',
        brand: 'hikvision',
        kind: 'barrier_relay',
        channelNames: ['A'],
      });
      expect(releHik.status).toBe(400);
      expect(errorsOf(releHik)).toContain('Shelly es solo para los relés de barrera');
    });

    test('una cámara pide sentido y no lleva canales', async () => {
      const sinSentido = await addDevice({ guardPostId: post1, name: 'X', brand: 'dahua', kind: 'plate_camera' });
      expect(sinSentido.status).toBe(400);
      expect(errorsOf(sinSentido)).toContain('Elegí si el equipo mira la entrada o la salida');
      const conCanales = await addDevice({
        guardPostId: post1,
        name: 'X',
        brand: 'dahua',
        kind: 'plate_camera',
        direction: 'entry',
        channelNames: ['A'],
      });
      expect(conCanales.status).toBe(400);
    });

    test('solo soporte da de alta relés', async () => {
      for (const who of ['adminA', 'chiefA', 'guardA']) {
        expect(
          (await addDevice({ guardPostId: post1, name: 'X', brand: 'shelly', kind: 'barrier_relay', channelNames: ['A'] }, who))
            .status,
        ).toBe(403);
      }
    });

    test('el relé no lee: no sube lecturas ni se simula', async () => {
      const r = await relay();
      const res = await read(r.key, vecinaPlate);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Este equipo es un relé de barrera: no lee, solo abre.');
      const sim = await api()
        .post(`${base()}/devices/${r.id}/simulate`)
        .set(as('support'))
        .send({ value: vecinaPlate });
      expect(sim.status).toBe(409);
    });

    test('el agente recibe del relé sus canales y cuánto dura el pulso', async () => {
      const r = await relay({ channelNames: ['Entrada', 'Salida'], username: 'admin', password: 'clave-shelly' });
      const res = await api().get('/device-agent/config').set('x-device-key', r.key).expect(200);
      expect(res.body).toMatchObject({
        brand: 'shelly',
        kind: 'barrier_relay',
        direction: null,
        host: '192.168.1.40',
        username: 'admin',
        password: 'clave-shelly',
        channels: [
          { channel: 1, name: 'Entrada' },
          { channel: 2, name: 'Salida' },
        ],
        pulseSeconds: 1,
      });
    });
  });

  describe('qué canal abre la barrera de cada equipo', () => {
    test('soporte cablea la cámara al canal 2: la lectura que abre manda la orden al relé, con su canal', async () => {
      const r = await relay();
      const cam = await camera();
      const res = await wire(cam.id, { relayDeviceId: r.id, relayChannel: 2 });
      expect(res.status).toBe(201);
      expect(res.body.relay).toEqual({ deviceId: r.id, deviceName: expect.any(String), channel: 2, channelName: 'Entrada visitas' });
      expect((await auditOf('device.wire')).at(-1)?.detail).toEqual({
        deviceId: cam.id,
        relayDeviceId: r.id,
        relayChannel: 2,
      });

      const lectura = await read(cam.key, vecinaPlate);
      expect(lectura.status).toBe(201);
      expect(lectura.body.decision).toBe('opened');
      expect((await commands(cam.key).expect(200)).body).toEqual([]);
      const ordenes = (await commands(r.key).expect(200)).body;
      expect(ordenes).toHaveLength(1);
      expect(ordenes[0]).toMatchObject({ action: 'open', channel: 2, fromDeviceId: cam.id });
      // Se entrega una sola vez.
      expect((await commands(r.key).expect(200)).body).toEqual([]);
    });

    test('se puede cablear al darla de alta, y sin relé la orden sigue yendo al equipo', async () => {
      const r = await relay();
      const cam = await camera({ relayDeviceId: r.id, relayChannel: 1 });
      expect(cam.relay).toMatchObject({ deviceId: r.id, channel: 1, channelName: 'Entrada propietarios' });
      const sola = await camera();
      expect(sola.relay).toBeNull();
      expect((await read(sola.key, vecinaPlate)).body.decision).toBe('opened');
      const ordenes = (await commands(sola.key).expect(200)).body;
      expect(ordenes).toHaveLength(1);
      expect(ordenes[0]).toMatchObject({ channel: null });
    });

    test('se desconecta mandando el relé vacío', async () => {
      const r = await relay();
      const cam = await camera({ relayDeviceId: r.id, relayChannel: 1 });
      const res = await wire(cam.id, { relayDeviceId: null });
      expect(res.status).toBe(201);
      expect(res.body.relay).toBeNull();
    });

    test('el relé tiene que ser de ese puesto, estar en servicio y tener ese canal', async () => {
      const r = await relay({ channelNames: ['Entrada'] });
      const cam = await camera();
      const sinCanal = await wire(cam.id, { relayDeviceId: r.id, relayChannel: 2 });
      expect(sinCanal.status).toBe(400);
      expect(sinCanal.body.message).toBe('Ese relé tiene 1 canal: elegí uno de 1 a 1.');
      const otroPuesto = await relay({ guardPostId: post2 });
      const lejos = await wire(cam.id, { relayDeviceId: otroPuesto.id, relayChannel: 1 });
      expect(lejos.status).toBe(409);
      expect(lejos.body.message).toBe('El relé tiene que estar en el mismo puesto o sector que el equipo.');
      const camara = await camera();
      const noEsRele = await wire(cam.id, { relayDeviceId: camara.id, relayChannel: 1 });
      expect(noEsRele.status).toBe(409);
      expect(noEsRele.body.message).toBe('Ese equipo no es un relé de barrera.');
      const ajeno = await addDevice(
        { guardPostId: postB, name: 'Ajeno', brand: 'shelly', kind: 'barrier_relay', channelNames: ['A'] },
        'support',
        barrioB,
      );
      expect(ajeno.status).toBe(201);
      expect((await wire(cam.id, { relayDeviceId: ajeno.body.id, relayChannel: 1 })).status).toBe(404);
      const deBaja = await relay();
      await api().post(`${base()}/devices/${deBaja.id}/retire`).set(as('support')).expect(201);
      expect((await wire(cam.id, { relayDeviceId: deBaja.id, relayChannel: 1 })).status).toBe(409);
    });

    test('un relé no se cablea a otro relé', async () => {
      const r1 = await relay();
      const r2 = await relay();
      const res = await wire(r1.id, { relayDeviceId: r2.id, relayChannel: 1 });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Un relé de barrera no se cablea a otro relé.');
    });

    test('solo soporte cablea', async () => {
      const r = await relay();
      const cam = await camera();
      for (const who of ['adminA', 'chiefA', 'guardA']) {
        expect((await wire(cam.id, { relayDeviceId: r.id, relayChannel: 1 }, who)).status).toBe(403);
      }
    });

    test('un relé con equipos cableados no se da de baja', async () => {
      const r = await relay();
      await camera({ relayDeviceId: r.id, relayChannel: 3 });
      const res = await api().post(`${base()}/devices/${r.id}/retire`).set(as('support'));
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Hay equipos que abren su barrera con este relé: primero conectalos a otro o desconectalos.',
      );
    });

    test('la administración ve qué canal abre cada equipo, sin los datos de conexión', async () => {
      const r = await relay();
      const cam = await camera({ relayDeviceId: r.id, relayChannel: 3 });
      const list = (await api().get(`${base()}/devices`).set(as('adminA')).expect(200)).body as Body[];
      expect(list.find((d) => d.id === cam.id)).toMatchObject({
        relay: { deviceId: r.id, channel: 3, channelName: 'Salida' },
      });
      expect(list.find((d) => d.id === r.id)).toMatchObject({ channelNames: ['Entrada propietarios', 'Entrada visitas', 'Salida'] });
      expect(list.find((d) => d.id === r.id)).not.toHaveProperty('connection');
    });
  });

  describe('desde el puesto', () => {
    test('el guardia ve el relé con sus barreras y abre una a mano, con motivo', async () => {
      const r = await relay({ name: 'Shelly del puesto' });
      const listed = (await api().get(`${base()}/guard/devices`).set(as('guardA')).expect(200)).body as Body[];
      expect(listed.find((d) => d.id === r.id)).toMatchObject({
        kind: 'barrier_relay',
        channelNames: ['Entrada propietarios', 'Entrada visitas', 'Salida'],
      });
      const res = await api()
        .post(`${base()}/devices/${r.id}/open`)
        .set(as('guardA'))
        .send({ reason: 'Visita registrada a mano', channel: 2 });
      expect(res.status).toBe(201);
      const ordenes = (await commands(r.key).expect(200)).body;
      expect(ordenes).toEqual([expect.objectContaining({ channel: 2, reason: 'Visita registrada a mano', fromDeviceId: null })]);
      expect((await auditOf('device.open')).at(-1)?.detail).toMatchObject({ deviceId: r.id, channel: 2 });
    });

    test('abrir un relé pide qué barrera, y que exista', async () => {
      const r = await relay({ channelNames: ['Entrada', 'Salida'] });
      const sinCanal = await api().post(`${base()}/devices/${r.id}/open`).set(as('guardA')).send({ reason: 'X' });
      expect(sinCanal.status).toBe(400);
      expect(sinCanal.body.message).toBe('Elegí qué barrera abrir.');
      const fuera = await api()
        .post(`${base()}/devices/${r.id}/open`)
        .set(as('guardA'))
        .send({ reason: 'X', channel: 3 });
      expect(fuera.status).toBe(400);
      expect(fuera.body.message).toBe('Ese relé tiene 2 canales: elegí uno de 1 a 2.');
    });

    test('abrir a mano una cámara cableada manda la orden a su canal del relé', async () => {
      const r = await relay();
      const cam = await camera({ relayDeviceId: r.id, relayChannel: 3 });
      await api()
        .post(`${base()}/devices/${cam.id}/open`)
        .set(as('guardA'))
        .send({ reason: 'No leyó la patente' })
        .expect(201);
      expect((await commands(cam.key).expect(200)).body).toEqual([]);
      expect((await commands(r.key).expect(200)).body).toEqual([
        expect.objectContaining({ channel: 3, fromDeviceId: cam.id, reason: 'No leyó la patente' }),
      ]);
    });

    test('completar una lectura desde el puesto abre por el relé', async () => {
      const r = await relay();
      const cam = await camera({ relayDeviceId: r.id, relayChannel: 1 });
      const lectura = await read(cam.key, 'ZZ999ZZ');
      expect(lectura.body.decision).toBe('guard');
      const res = await api()
        .post(`${base()}/movements/entries`)
        .set(as('guardA'))
        .send({ personId: vecinaId, lotId: uf60, deviceReadId: lectura.body.readId });
      expect(res.status).toBe(201);
      expect((await commands(r.key).expect(200)).body).toEqual([
        expect.objectContaining({ channel: 1, fromDeviceId: cam.id }),
      ]);
    });
  });
});
