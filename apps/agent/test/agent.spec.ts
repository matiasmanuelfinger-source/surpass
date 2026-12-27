import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Agent, pushToken } from '../src/agent';
import { Command, DeviceConfig, RosterEntry } from '../src/types';
import { FakeServer, json, until } from './fakes';

/**
 * El agente completo, contra un SurPass y unos equipos de mentira: lee las claves de los equipos
 * de un archivo, baja la configuración de cada uno, sube lo que leen, busca las órdenes de abrir
 * y se las da al relé o al propio equipo, y mantiene cargadas las caras de cada facial.
 */
interface FakeDevice {
  config: DeviceConfig;
  commands: Command[];
  roster: RosterEntry[];
  reads: string[];
  reports: { personId: string; photoId: string | null; result: string; message: string | null }[];
  failReads?: number;
}

describe('agente del barrio', () => {
  let surpass: FakeServer;
  let shelly: FakeServer;
  let hik: FakeServer;
  let agent: Agent | null = null;
  let dir: string;
  const devices = new Map<string, FakeDevice>();
  const photos = new Map<string, Buffer>();
  const logs: string[] = [];

  const add = (key: string, config: Partial<DeviceConfig> & Pick<DeviceConfig, 'id' | 'brand' | 'kind'>) => {
    const d: FakeDevice = {
      config: {
        name: `Equipo ${config.id.slice(0, 4)}`,
        direction: config.kind === 'barrier_relay' ? null : 'entry',
        host: '127.0.0.1',
        port: null,
        username: null,
        password: null,
        model: null,
        serialNumber: null,
        ...config,
      },
      commands: [],
      roster: [],
      reads: [],
      reports: [],
    };
    devices.set(key, d);
    return d;
  };
  const keysFile = () => join(dir, 'claves.txt');
  const start = async (over: Partial<ConstructorParameters<typeof Agent>[0]> = {}) => {
    agent = new Agent({
      apiUrl: surpass.url,
      keysFile: keysFile(),
      stateDir: dir,
      port: 0,
      commandsEveryMs: 30,
      configEveryMs: 100,
      facesEveryMs: 100,
      readRetryWindowMs: 1000,
      log: (m) => logs.push(m),
      ...over,
    });
    await agent.start();
    return agent;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const health = async (): Promise<any> => (await fetch(`http://127.0.0.1:${agent!.port}/salud`)).json();
  const push = (path: string, body: string, contentType = 'application/xml') =>
    fetch(`http://127.0.0.1:${agent!.port}${path}`, { method: 'POST', headers: { 'Content-Type': contentType }, body });

  beforeAll(async () => {
    surpass = await new FakeServer((req, res) => {
      const d = devices.get(String(req.headers['x-device-key'] ?? ''));
      if (!d) return json(res, { message: 'Clave de equipo inválida' }, 401);
      const path = new URL(req.url, 'http://x').pathname;
      if (path === '/device-agent/config') return json(res, d.config);
      if (path === '/device-agent/commands') return json(res, d.commands.splice(0));
      if (path === '/device-agent/reads') {
        if (d.failReads && d.failReads-- > 0) return json(res, { message: 'caída' }, 503);
        d.reads.push(JSON.parse(req.body.toString()).value);
        return json(res, { decision: 'opened', reason: 'Residente', fullName: 'Olga', lotCode: '50' }, 201);
      }
      if (path === '/device-agent/faces') return json(res, d.roster);
      if (path.startsWith('/device-agent/faces/') && path !== '/device-agent/faces/report') {
        const photo = photos.get(path.split('/').pop()!);
        if (!photo) return json(res, { message: 'no' }, 404);
        res.setHeader('Content-Type', 'image/jpeg');
        return res.end(photo);
      }
      if (path === '/device-agent/faces/report') {
        d.reports.push(...JSON.parse(req.body.toString()).results);
        return json(res, { saved: 1 }, 201);
      }
      json(res, { message: 'no existe' }, 404);
    }).start();
    shelly = await new FakeServer((_req, res) => json(res, { was_on: false })).start();
    hik = await new FakeServer((_req, res) => json(res, { statusCode: 1 })).start();
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agente-'));
    devices.clear();
    logs.length = 0;
    for (const s of [surpass, shelly, hik]) s.seen.length = 0;
  });

  afterEach(async () => {
    await agent?.stop();
    agent = null;
  });

  afterAll(async () => {
    await Promise.all([surpass.stop(), shelly.stop(), hik.stop()]);
  });

  const camId = 'aaaaaaaa-0000-4000-8000-000000000001';
  const relayId = 'aaaaaaaa-0000-4000-8000-000000000002';
  const faceId = 'aaaaaaaa-0000-4000-8000-000000000003';
  const zkId = 'aaaaaaaa-0000-4000-8000-000000000004';
  const camKey = `sp.c.${camId}.secreto1`;
  const relayKey = `sp.c.${relayId}.secreto2`;
  const faceKey = `sp.c.${faceId}.secreto3`;
  const zkKey = `sp.c.${zkId}.secreto4`;

  test('lee las claves del archivo (una por renglón, se ignoran los comentarios) y baja cada equipo', async () => {
    add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    add(relayKey, { id: relayId, brand: 'shelly', kind: 'barrier_relay', port: shelly.port, channels: [{ channel: 1, name: 'Entrada' }], pulseSeconds: 1 });
    writeFileSync(keysFile(), `# Claves de los equipos\n${camKey}\n\n  ${relayKey}  \n`);
    await start();
    const h = await health();
    expect(h.equipos.map((e: { nombre: string; estado: string }) => e.estado)).toEqual(['ok', 'ok']);
    expect(JSON.stringify(h)).not.toContain('secreto');
  });

  test('una clave que SurPass no acepta queda con su error y los demás equipos siguen', async () => {
    add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    writeFileSync(keysFile(), `${camKey}\nsp.c.${relayId}.mala\n`);
    await start();
    const h = await health();
    expect(h.equipos).toHaveLength(2);
    expect(h.equipos[1]).toMatchObject({ estado: 'error' });
    expect(h.equipos[1].error).toMatch(/clave/i);
    expect(h.equipos[1].nombre).toBe(`Equipo ${relayId.slice(0, 8)}`);
    expect(JSON.stringify(h)).not.toContain('mala');
    expect(h.ok).toBe(false);
  });

  test('la cámara Hikvision avisa una patente a su dirección y el agente la sube con su clave', async () => {
    const cam = add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    writeFileSync(keysFile(), camKey);
    await start();
    const res = await push(`/hikvision/${camId}/${pushToken(camKey)}`, '<EventNotificationAlert><eventType>ANPR</eventType><ANPR><licensePlate>AC123BD</licensePlate></ANPR></EventNotificationAlert>');
    expect(res.status).toBe(200);
    await until(() => cam.reads.length === 1);
    expect(cam.reads).toEqual(['AC123BD']);
    await until(() => logs.some((l) => l.includes('AC123BD') && l.includes('abrió')));
  });

  test('a la dirección de la cámara sin la parte secreta, o con otra, no le hace caso', async () => {
    const cam = add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    writeFileSync(keysFile(), camKey);
    await start();
    const body = '<EventNotificationAlert><eventType>ANPR</eventType><ANPR><licensePlate>AC123BD</licensePlate></ANPR></EventNotificationAlert>';
    expect((await push(`/hikvision/${camId}`, body)).status).toBe(404);
    expect((await push(`/hikvision/${camId}/0000000000000000`, body)).status).toBe(404);
    await new Promise((r) => setTimeout(r, 100));
    expect(cam.reads).toEqual([]);
  });

  test('deja escritas las direcciones que hay que cargar en cada cámara o facial Hikvision', async () => {
    add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port, name: 'Cámara de entrada' });
    writeFileSync(keysFile(), camKey);
    await start();
    const text = readFileSync(join(dir, 'direcciones-para-los-equipos.txt'), 'utf8');
    expect(text).toContain('Cámara de entrada');
    expect(text).toContain(`/hikvision/${camId}/${pushToken(camKey)}`);
  });

  test('si SurPass no contesta, reintenta la lectura un rato', async () => {
    const cam = add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    cam.failReads = 2;
    writeFileSync(keysFile(), camKey);
    await start();
    await push(`/hikvision/${camId}/${pushToken(camKey)}`, '<EventNotificationAlert><eventType>ANPR</eventType><ANPR><licensePlate>AB987CD</licensePlate></ANPR></EventNotificationAlert>');
    await until(() => cam.reads.length === 1);
  });

  test('pero una lectura que no pudo subir a tiempo se descarta: no abre la barrera minutos después', async () => {
    const cam = add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    cam.failReads = 1000;
    writeFileSync(keysFile(), camKey);
    await start({ readRetryWindowMs: 200 });
    await push(`/hikvision/${camId}/${pushToken(camKey)}`, '<EventNotificationAlert><eventType>ANPR</eventType><ANPR><licensePlate>AB987CD</licensePlate></ANPR></EventNotificationAlert>');
    await until(() => logs.some((l) => /no se pudo subir/.test(l)));
    cam.failReads = 0;
    await new Promise((r) => setTimeout(r, 200));
    expect(cam.reads).toEqual([]);
  });

  test('una orden para el relé le da el pulso al canal de la barrera, con el tiempo que dice SurPass', async () => {
    const relay = add(relayKey, {
      id: relayId,
      brand: 'shelly',
      kind: 'barrier_relay',
      port: shelly.port,
      channels: [{ channel: 1, name: 'Entrada' }, { channel: 2, name: 'Salida' }],
      pulseSeconds: 1,
    });
    writeFileSync(keysFile(), relayKey);
    await start();
    relay.commands.push({ id: 'c1', action: 'open', channel: 2, fromDeviceId: camId, reason: 'Residente', createdAt: new Date().toISOString() });
    await until(() => shelly.seen.length === 1);
    const q = new URL(shelly.seen[0].url, 'http://x').searchParams;
    expect([q.get('id'), q.get('on'), q.get('toggle_after')]).toEqual(['1', 'true', '1']);
    await until(() => logs.some((l) => l.includes('Salida')));
  });

  test('una orden para una cámara sin relé abre su propia barrera', async () => {
    const cam = add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port, password: 'x', username: 'admin' });
    writeFileSync(keysFile(), camKey);
    await start();
    cam.commands.push({ id: 'c2', action: 'open', channel: null, fromDeviceId: null, reason: 'Abrió el guardia', createdAt: new Date().toISOString() });
    await until(() => hik.seen.some((s) => s.url === '/ISAPI/Parking/channels/1/barrierGate'));
  });

  test('si el relé falla, lo deja escrito y sigue con las órdenes que vengan', async () => {
    const relay = add(relayKey, { id: relayId, brand: 'shelly', kind: 'barrier_relay', port: 1, channels: [{ channel: 1, name: 'Entrada' }], pulseSeconds: 1 });
    writeFileSync(keysFile(), relayKey);
    await start();
    relay.commands.push({ id: 'c3', action: 'open', channel: 1, fromDeviceId: null, reason: 'x', createdAt: new Date().toISOString() });
    await until(() => logs.some((l) => /No se pudo abrir/.test(l)));
    const h = await health();
    expect(h.equipos[0].error).toMatch(/no contestó|No se pudo/);
  });

  test('carga en el facial a quien le toca, quita a quien ya no, y avisa a SurPass', async () => {
    const face = add(faceKey, { id: faceId, brand: 'hikvision', kind: 'face_terminal', port: hik.port, username: 'admin', password: 'x' });
    photos.set('f1', Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]));
    photos.set('f2', Buffer.from([0xff, 0xd8, 2, 0xff, 0xd9]));
    face.roster = [
      { personId: 'p1', documentNumber: '30111222', fullName: 'Olga', photoId: 'f1' },
      { personId: 'p2', documentNumber: '27999888', fullName: 'Juan', photoId: 'f2' },
    ];
    writeFileSync(keysFile(), faceKey);
    await start();
    await until(() => face.reports.length === 2);
    expect(face.reports.map((r) => [r.personId, r.result, r.photoId])).toEqual([
      ['p1', 'loaded', 'f1'],
      ['p2', 'loaded', 'f2'],
    ]);
    const setups = () => hik.seen.filter((s) => s.url.startsWith('/ISAPI/Intelligent/FDLib/FDSetUp')).length;
    expect(setups()).toBe(2);

    // Juan ya no entra y a Olga le cambiaron la foto.
    photos.set('f3', Buffer.from([0xff, 0xd8, 3, 0xff, 0xd9]));
    face.roster = [{ personId: 'p1', documentNumber: '30111222', fullName: 'Olga', photoId: 'f3' }];
    await until(() => face.reports.length === 4);
    expect(face.reports.slice(2).map((r) => [r.personId, r.result]).sort()).toEqual([
      ['p1', 'loaded'],
      ['p2', 'removed'],
    ]);
    expect(hik.seen.some((s) => s.url.startsWith('/ISAPI/AccessControl/UserInfo/Delete'))).toBe(true);
  });

  test('lo que ya cargó lo recuerda aunque el agente se reinicie: no vuelve a subir lo mismo', async () => {
    const face = add(faceKey, { id: faceId, brand: 'hikvision', kind: 'face_terminal', port: hik.port, username: 'admin', password: 'x' });
    photos.set('f1', Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]));
    face.roster = [{ personId: 'p1', documentNumber: '30111222', fullName: 'Olga', photoId: 'f1' }];
    writeFileSync(keysFile(), faceKey);
    await start();
    await until(() => face.reports.length === 1);
    await agent!.stop();
    hik.seen.length = 0;
    await start();
    await new Promise((r) => setTimeout(r, 400));
    expect(hik.seen.filter((s) => s.url.includes('FDSetUp'))).toHaveLength(0);
    expect(face.reports).toHaveLength(1);
  });

  test('si el facial rechaza una foto, avisa la falla y la vuelve a intentar más tarde', async () => {
    const face = add(faceKey, { id: faceId, brand: 'hikvision', kind: 'face_terminal', port: hik.port, username: 'admin', password: 'x' });
    photos.set('f1', Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]));
    face.roster = [{ personId: 'p1', documentNumber: '30111222', fullName: 'Olga', photoId: 'f1' }];
    hik.setHandler((req, res) =>
      req.url.includes('FDSetUp') ? json(res, { statusCode: 6, subStatusCode: 'faceQualityLow' }) : json(res, { statusCode: 1 }),
    );
    try {
      writeFileSync(keysFile(), faceKey);
      await start();
      await until(() => face.reports.length >= 2);
      expect(face.reports[0]).toMatchObject({ personId: 'p1', result: 'failed' });
      expect(face.reports[0].message).toMatch(/faceQualityLow/);
    } finally {
      hik.setHandler((_req, res) => json(res, { statusCode: 1 }));
    }
  });

  test('si SurPass todavía no estaba al arrancar, el equipo vuelve a probar sin esperar minutos', async () => {
    writeFileSync(keysFile(), camKey);
    await start({ configEveryMs: 60_000 });
    expect((await health()).equipos[0].estado).toBe('error');
    add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    await until(async () => (await health()).equipos[0].estado === 'ok', 12_000);
  }, 15_000);

  test('un equipo nuevo en el archivo de claves se suma sin reiniciar el agente', async () => {
    const cam = add(camKey, { id: camId, brand: 'hikvision', kind: 'plate_camera', port: hik.port });
    writeFileSync(keysFile(), '');
    await start();
    writeFileSync(keysFile(), camKey);
    await until(async () => (await health()).equipos.length === 1);
    await push(`/hikvision/${camId}/${pushToken(camKey)}`, '<EventNotificationAlert><eventType>ANPR</eventType><ANPR><licensePlate>AA111AA</licensePlate></ANPR></EventNotificationAlert>');
    await until(() => cam.reads.length === 1);
  });

  test('un ZKTeco se presenta con su número de serie, sube sus marcas y recibe la orden de abrir', async () => {
    const zk = add(zkKey, { id: zkId, brand: 'zkteco', kind: 'face_terminal', serialNumber: 'CKJX0001', host: null });
    writeFileSync(keysFile(), zkKey);
    await start();
    const base = `http://127.0.0.1:${agent!.port}/iclock`;
    expect(await (await fetch(`${base}/cdata?SN=CKJX0001&options=all`)).text()).toMatch(/^GET OPTION FROM: CKJX0001/);
    const now = new Date(Date.now() - 3 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
    await fetch(`${base}/cdata?SN=CKJX0001&table=ATTLOG`, { method: 'POST', body: `30111222\t${now}\t0\t15\n` });
    await until(() => zk.reads.length === 1);
    expect(zk.reads).toEqual(['30111222']);
    zk.commands.push({ id: 'c9', action: 'open', channel: null, fromDeviceId: null, reason: 'x', createdAt: new Date().toISOString() });
    let got = '';
    await until(async () => {
      got = await (await fetch(`${base}/getrequest?SN=CKJX0001`)).text();
      return got !== 'OK';
    });
    expect(got).toMatch(/^C:\d+:CONTROL DEVICE 01010105/);
  });
});
