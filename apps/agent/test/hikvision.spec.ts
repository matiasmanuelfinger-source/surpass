import { hikvisionDriver, valueFromHikvisionEvent } from '../src/drivers/hikvision';
import { DeviceConfig } from '../src/types';
import { FakeServer, Seen, digestGate, json } from './fakes';

/**
 * Hikvision: la cámara de patentes y el terminal facial avisan solos cada lectura a un servidor
 * HTTP («HTTP listening» o «Alarm host»), que es el agente. Para abrir y para cargar las caras se
 * le habla al equipo por ISAPI, con digest MD5.
 */
const multipart = (boundary: string, parts: { name: string; type: string; body: string | Buffer }[]) =>
  Buffer.concat(
    parts.flatMap((p) => [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\nContent-Type: ${p.type}\r\n\r\n`),
      Buffer.isBuffer(p.body) ? p.body : Buffer.from(p.body),
      Buffer.from('\r\n'),
    ]).concat([Buffer.from(`--${boundary}--\r\n`)]),
  );

const anprXml = (plate: string) => `<?xml version="1.0" encoding="UTF-8"?>
<EventNotificationAlert version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
<ipAddress>192.168.1.64</ipAddress><channelID>1</channelID><dateTime>2026-12-27T10:15:00-03:00</dateTime>
<eventType>ANPR</eventType><eventState>active</eventState>
<ANPR><country>AR</country><licensePlate>${plate}</licensePlate><direction>forward</direction><confidenceLevel>98</confidenceLevel></ANPR>
</EventNotificationAlert>`;

const acsJson = (ev: Record<string, unknown>) =>
  JSON.stringify({
    ipAddress: '192.168.1.70',
    dateTime: '2026-12-27T10:16:00-03:00',
    eventType: 'AccessControllerEvent',
    eventState: 'active',
    AccessControllerEvent: { majorEventType: 5, subEventType: 75, ...ev },
  });

describe('Hikvision: lo que avisa el equipo', () => {
  const ev = (contentType: string, body: string | Buffer, query = '') =>
    ({ contentType, body: Buffer.isBuffer(body) ? body : Buffer.from(body), query: new URLSearchParams(query) });

  test('la cámara de patentes manda un XML con la patente, junto con las fotos', () => {
    const body = multipart('frontera', [
      { name: 'anpr.xml', type: 'application/xml', body: anprXml('AC 123 BD') },
      { name: 'licensePlatePicture.jpg', type: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0x00, 0x3c, 0xff, 0xd9]) },
    ]);
    expect(valueFromHikvisionEvent('plate_camera', ev('multipart/form-data; boundary=frontera', body))).toBe('AC 123 BD');
  });

  test('algunos modelos mandan la patente en la dirección, con las fotos en el cuerpo', () => {
    const e = ev('image/jpeg', Buffer.from([0xff, 0xd8]), 'channelID=1&eventType=vehicleDetection&licensePlate=AB987CD');
    expect(valueFromHikvisionEvent('plate_camera', e)).toBe('AB987CD');
  });

  test('una patente que la cámara no pudo leer no se sube', () => {
    expect(valueFromHikvisionEvent('plate_camera', ev('application/xml', anprXml('unknown')))).toBeNull();
    expect(valueFromHikvisionEvent('plate_camera', ev('application/xml', anprXml('')))).toBeNull();
  });

  test('el facial manda el número de la persona (su DNI) en un JSON event_log', () => {
    const body = multipart('b', [{ name: 'event_log', type: 'application/json', body: acsJson({ employeeNoString: '30111222', name: 'Olga' }) }]);
    expect(valueFromHikvisionEvent('face_terminal', ev('multipart/form-data; boundary=b', body))).toBe('30111222');
  });

  test('o en XML, según el firmware', () => {
    const xml = `<EventNotificationAlert><eventType>AccessControllerEvent</eventType><AccessControllerEvent>
      <majorEventType>5</majorEventType><subEventType>75</subEventType><employeeNoString>27999888</employeeNoString>
      </AccessControllerEvent></EventNotificationAlert>`;
    expect(valueFromHikvisionEvent('face_terminal', ev('application/xml', xml))).toBe('27999888');
  });

  test('una cara desconocida (sin número de persona) no se sube', () => {
    expect(valueFromHikvisionEvent('face_terminal', ev('application/json', acsJson({ subEventType: 76 })))).toBeNull();
  });

  test('el lector de TAG manda el número de la tarjeta', () => {
    expect(
      valueFromHikvisionEvent('tag_reader', ev('application/json', acsJson({ subEventType: 1, cardNo: '0012345678' }))),
    ).toBe('0012345678');
  });

  test('el latido y los avisos que no son lecturas se ignoran', () => {
    const heartbeat = '<EventNotificationAlert><eventType>heartBeat</eventType></EventNotificationAlert>';
    expect(valueFromHikvisionEvent('plate_camera', ev('application/xml', heartbeat))).toBeNull();
    expect(valueFromHikvisionEvent('face_terminal', ev('application/xml', heartbeat))).toBeNull();
  });
});

describe('Hikvision: lo que el agente le pide al equipo', () => {
  let device: FakeServer;
  const handled: Record<string, (req: Seen) => unknown> = {};
  const gate = digestGate({ user: 'admin', password: 'Hik12345', realm: 'IP Camera(J1234)', algorithm: 'MD5' });
  const cfg = (kind: DeviceConfig['kind']): DeviceConfig => ({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Equipo Hikvision',
    brand: 'hikvision',
    kind,
    direction: 'entry',
    host: '127.0.0.1',
    port: device.port,
    username: 'admin',
    password: 'Hik12345',
    model: null,
    serialNumber: null,
  });

  beforeAll(async () => {
    device = await new FakeServer((req, res) => {
      if (!gate(req, res)) return;
      const path = new URL(req.url, 'http://x').pathname;
      const out = handled[`${req.method} ${path}`]?.(req);
      if (out === undefined) return json(res, { statusCode: 4, subStatusCode: 'notSupport' }, 404);
      json(res, out);
    }).start();
  });
  afterAll(() => device.stop());
  beforeEach(() => {
    device.seen.length = 0;
    for (const k of Object.keys(handled)) delete handled[k];
  });
  const authed = () => device.seen.filter((s) => s.headers.authorization);

  test('la cámara de patentes abre su barrera con Parking barrierGate', async () => {
    handled['PUT /ISAPI/Parking/channels/1/barrierGate'] = () => ({ statusCode: 1 });
    await hikvisionDriver.open!(cfg('plate_camera'), null);
    const [req] = authed();
    expect(req.body.toString()).toContain('<ctrlMode>open</ctrlMode>');
  });

  test('el facial y el lector abren su puerta con RemoteControl', async () => {
    handled['PUT /ISAPI/AccessControl/RemoteControl/door/1'] = () => ({ statusCode: 1 });
    await hikvisionDriver.open!(cfg('face_terminal'), null);
    expect(authed()[0].body.toString()).toContain('<cmd>open</cmd>');
  });

  test('si el equipo dice que no, la apertura falla con su respuesta', async () => {
    await expect(hikvisionDriver.open!(cfg('face_terminal'), null)).rejects.toThrow(/404/);
  });

  test('cargar una cara: alta o cambio de la persona con su DNI y después la foto', async () => {
    handled['PUT /ISAPI/AccessControl/UserInfo/SetUp'] = () => ({ statusCode: 1 });
    handled['PUT /ISAPI/Intelligent/FDLib/FDSetUp'] = () => ({ statusCode: 1 });
    const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    await hikvisionDriver.faces!.upsert(cfg('face_terminal'), { documentNumber: '30111222', fullName: 'Olga Pérez' }, jpeg);
    const [user, face] = authed();
    expect(JSON.parse(user.body.toString()).UserInfo).toMatchObject({ employeeNo: '30111222', name: 'Olga Pérez', userType: 'normal' });
    const sent = face.body.toString('latin1');
    expect(face.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(sent).toContain('"FPID":"30111222"');
    expect(sent).toContain('"faceLibType":"blackFD"');
    expect(face.body.includes(jpeg)).toBe(true);
  });

  test('si el equipo rechaza la foto, la carga falla con lo que dijo', async () => {
    handled['PUT /ISAPI/AccessControl/UserInfo/SetUp'] = () => ({ statusCode: 1 });
    handled['PUT /ISAPI/Intelligent/FDLib/FDSetUp'] = () => ({ statusCode: 6, subStatusCode: 'faceQualityLow' });
    await expect(
      hikvisionDriver.faces!.upsert(cfg('face_terminal'), { documentNumber: '1', fullName: 'X' }, Buffer.from([1])),
    ).rejects.toThrow(/faceQualityLow/);
  });

  test('quitar una persona la borra del equipo con su cara', async () => {
    handled['PUT /ISAPI/AccessControl/UserInfo/Delete'] = () => ({ statusCode: 1 });
    await hikvisionDriver.faces!.remove(cfg('face_terminal'), '30111222');
    expect(JSON.parse(authed()[0].body.toString())).toEqual({
      UserInfoDelCond: { EmployeeNoList: [{ employeeNo: '30111222' }] },
    });
  });
});
