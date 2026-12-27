import { DahuaEventStream, dahuaDriver, valueFromDahuaEvent, watchDahua } from '../src/drivers/dahua';
import { DeviceConfig } from '../src/types';
import { FakeServer, Seen, digestGate, json, until } from './fakes';

/**
 * Dahua: el agente se suscribe a los eventos del equipo (`eventManager.cgi?action=attach`) y el
 * equipo los va mandando por la misma conexión, que no se cierra. La cámara de patentes (ITC)
 * avisa `TrafficJunction` con la patente y el facial `AccessControl` con el número de la persona.
 * Para abrir y cargar caras se usa su CGI, con digest MD5.
 */
const part = (boundary: string, text: string) =>
  `--${boundary}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}\r\n`;

const traffic = (plate: string) =>
  `Code=TrafficJunction;action=Pulse;index=0;data=${JSON.stringify({
    Object: { Text: plate, ObjectType: 'Plate' },
    TrafficCar: { PlateNumber: plate, PlateColor: 'White' },
  })}`;
const access = (data: Record<string, unknown>) =>
  `Code=AccessControl;action=Pulse;index=0;data=${JSON.stringify({ Status: 1, Method: 15, ...data })}`;

describe('Dahua: lo que avisa el equipo', () => {
  test('arma cada aviso aunque llegue cortado en pedazos', () => {
    const got: string[] = [];
    const stream = new DahuaEventStream('myboundary', (e) => got.push(`${e.code}:${e.action}`));
    const all = part('myboundary', traffic('AC123BD')) + part('myboundary', 'Heartbeat') + part('myboundary', access({ UserID: '1' }));
    for (let i = 0; i < all.length; i += 7) stream.push(Buffer.from(all.slice(i, i + 7)));
    expect(got).toEqual(['TrafficJunction:Pulse', 'AccessControl:Pulse']);
  });

  test('la cámara de patentes da la patente; el facial, el número de la persona; el lector, la tarjeta', () => {
    const events: Parameters<typeof valueFromDahuaEvent>[1][] = [];
    const stream = new DahuaEventStream('b', (e) => events.push(e));
    stream.push(Buffer.from(part('b', traffic('AB987CD')) + part('b', access({ UserID: '30111222', CardNo: 'A1B2C3D4' }))));
    expect(valueFromDahuaEvent('plate_camera', events[0])).toBe('AB987CD');
    expect(valueFromDahuaEvent('face_terminal', events[1])).toBe('30111222');
    expect(valueFromDahuaEvent('tag_reader', events[1])).toBe('A1B2C3D4');
    expect(valueFromDahuaEvent('face_terminal', events[0])).toBeNull();
  });

  test('una lectura rechazada por el equipo o sin datos no se sube', () => {
    const events: Parameters<typeof valueFromDahuaEvent>[1][] = [];
    const stream = new DahuaEventStream('b', (e) => events.push(e));
    stream.push(Buffer.from(part('b', access({ UserID: '', Status: 0 })) + part('b', traffic(''))));
    expect(valueFromDahuaEvent('face_terminal', events[0])).toBeNull();
    expect(valueFromDahuaEvent('plate_camera', events[1])).toBeNull();
  });
});

describe('Dahua: lo que el agente le pide al equipo', () => {
  let device: FakeServer;
  const gate = digestGate({ user: 'admin', password: 'Dahua123', realm: 'Login to 4L0123', algorithm: 'MD5' });
  let reply: (req: Seen) => { status: number; body: string } = () => ({ status: 200, body: 'OK' });
  const cfg = (kind: DeviceConfig['kind']): DeviceConfig => ({
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Equipo Dahua',
    brand: 'dahua',
    kind,
    direction: 'entry',
    host: '127.0.0.1',
    port: device.port,
    username: 'admin',
    password: 'Dahua123',
    model: null,
    serialNumber: null,
  });

  beforeAll(async () => {
    device = await new FakeServer((req, res) => {
      if (!gate(req, res)) return;
      const r = reply(req);
      res.statusCode = r.status;
      res.end(r.body);
    }).start();
  });
  afterAll(() => device.stop());
  beforeEach(() => {
    device.seen.length = 0;
    reply = () => ({ status: 200, body: 'OK' });
  });
  const authed = () => device.seen.filter((s) => s.headers.authorization).map((s) => ({ ...s, u: new URL(s.url, 'http://x') }));

  test('la cámara de patentes abre la barrera con openStrobe', async () => {
    await dahuaDriver.open!(cfg('plate_camera'), null);
    const [req] = authed();
    expect(req.u.pathname).toBe('/cgi-bin/trafficSnap.cgi');
    expect(req.u.searchParams.get('action')).toBe('openStrobe');
  });

  test('el facial abre su puerta con openDoor', async () => {
    await dahuaDriver.open!(cfg('face_terminal'), null);
    const [req] = authed();
    expect(req.u.pathname).toBe('/cgi-bin/accessControl.cgi');
    expect(req.u.searchParams.get('action')).toBe('openDoor');
  });

  test('si el equipo contesta Error, falla', async () => {
    reply = () => ({ status: 400, body: 'Error\r\nBad Request!' });
    await expect(dahuaDriver.open!(cfg('face_terminal'), null)).rejects.toThrow(/Error/);
  });

  test('cargar una cara: quita la que había, da de alta a la persona con su DNI y sube la foto', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 9, 9, 0xff, 0xd9]);
    await dahuaDriver.faces!.upsert(cfg('face_terminal'), { documentNumber: '30111222', fullName: 'Olga Pérez' }, jpeg);
    const [remove, user, face] = authed();
    expect(remove.u.pathname).toBe('/cgi-bin/AccessUser.cgi');
    expect(remove.u.searchParams.get('action')).toBe('removeMulti');
    expect(remove.u.searchParams.get('UserIDList[0]')).toBe('30111222');
    expect(user.u.searchParams.get('action')).toBe('insertMulti');
    expect(JSON.parse(user.body.toString()).UserList[0]).toMatchObject({ UserID: '30111222', UserName: 'Olga Pérez' });
    expect(face.u.pathname).toBe('/cgi-bin/AccessFace.cgi');
    expect(JSON.parse(face.body.toString()).FaceList[0]).toEqual({ UserID: '30111222', PhotoData: [jpeg.toString('base64')] });
  });

  test('si no había nadie para quitar, la carga sigue igual', async () => {
    reply = (req) =>
      req.url.includes('removeMulti') ? { status: 400, body: 'Error\r\nNot Found' } : { status: 200, body: 'OK' };
    await dahuaDriver.faces!.upsert(cfg('face_terminal'), { documentNumber: '1', fullName: 'X' }, Buffer.from([1]));
    expect(authed()).toHaveLength(3);
  });

  test('quitar una persona la borra del equipo', async () => {
    await dahuaDriver.faces!.remove(cfg('face_terminal'), '30111222');
    expect(authed()[0].u.searchParams.get('UserIDList[0]')).toBe('30111222');
  });

  test('se suscribe a los eventos y entrega cada lectura; si se corta, vuelve a conectar', async () => {
    let connections = 0;
    reply = () => ({ status: 200, body: '' });
    device.setHandler((req, res) => {
      if (!gate(req, res)) return;
      connections++;
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=myboundary' });
      res.write(part('myboundary', traffic(connections === 1 ? 'AA111AA' : 'BB222BB')));
      // La primera conexión se corta enseguida; la segunda queda abierta.
      if (connections === 1) setTimeout(() => res.end(), 30);
    });
    const values: string[] = [];
    const stop = watchDahua(cfg('plate_camera'), (v) => values.push(v), { retryMs: 50, onError: () => undefined });
    await until(() => values.length >= 2);
    stop();
    expect(values.slice(0, 2)).toEqual(['AA111AA', 'BB222BB']);
    const sub = new URL(device.seen.find((s) => s.headers.authorization)!.url, 'http://x');
    expect(sub.pathname).toBe('/cgi-bin/eventManager.cgi');
    expect(sub.searchParams.get('action')).toBe('attach');
    expect(sub.searchParams.get('codes')).toBe('[TrafficJunction]');
  });
});
