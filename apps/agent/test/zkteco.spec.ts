import { ZkPush } from '../src/drivers/zkteco';
import { DeviceConfig } from '../src/types';

/**
 * ZKTeco por PUSH (ADMS): el equipo es el que llama. Se presenta con su número de serie
 * (`/iclock/cdata?options=all`), sube cada marca (`table=ATTLOG` en los de asistencia, `rtlog` en
 * los de acceso) y pregunta cada pocos segundos si hay órdenes (`/iclock/getrequest`). Las
 * órdenes van como `C:<id>:<orden>` y el equipo avisa cómo le fue en `/iclock/devicecmd`.
 */
const face: DeviceConfig = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Facial ZKTeco',
  brand: 'zkteco',
  kind: 'face_terminal',
  direction: 'entry',
  host: null,
  port: null,
  username: null,
  password: null,
  model: 'SpeedFace-V5L',
  serialNumber: 'CKJX201360001',
};
const tag: DeviceConfig = { ...face, id: '44444444-4444-4444-8444-444444444444', kind: 'tag_reader', serialNumber: 'AJYS2000000' };

describe('ZKTeco PUSH', () => {
  let values: { device: string; value: string }[];
  let unknown: string[];
  let now: Date;
  let zk: ZkPush;
  const call = (method: string, path: string, query: Record<string, string>, body = '') =>
    zk.handle({ method, path, query: new URLSearchParams(query), body: Buffer.from(body) });
  const sn = face.serialNumber!;

  beforeEach(() => {
    values = [];
    unknown = [];
    now = new Date('2026-12-27T13:15:30Z'); // 10:15:30 en Argentina
    zk = new ZkPush({
      devices: () => [face, tag],
      onValue: (d, value) => values.push({ device: d.id, value }),
      onUnknown: (serial) => unknown.push(serial),
      now: () => now,
      commandTimeoutMs: 500,
    });
  });

  test('al presentarse le contesta la configuración para que suba las marcas al momento', () => {
    const res = call('GET', '/iclock/cdata', { SN: sn, options: 'all', pushver: '2.4.1' });
    expect(res.status).toBe(200);
    expect(res.body).toMatch(new RegExp(`^GET OPTION FROM: ${sn}\\n`));
    expect(res.body).toContain('Realtime=1');
    expect(res.body).toContain('TransFlag=');
    expect(res.body).toContain('TimeZone=-3');
  });

  test('una marca del facial sube el número de la persona (su DNI)', () => {
    const res = call('POST', '/iclock/cdata', { SN: sn, table: 'ATTLOG', Stamp: '9999' }, '30111222\t2026-12-27 10:15:20\t0\t15\t0\t0\n');
    expect(res.body).toBe('OK: 1');
    expect(values).toEqual([{ device: face.id, value: '30111222' }]);
  });

  test('las marcas viejas que sube al reconectarse no abren nada', () => {
    call(
      'POST',
      '/iclock/cdata',
      { SN: sn, table: 'ATTLOG' },
      '111\t2026-12-27 08:00:00\t0\t15\n222\t2026-12-27 10:14:00\t0\t15\n',
    );
    expect(values.map((v) => v.value)).toEqual(['222']);
  });

  test('en un equipo de acceso, el lector de TAG sube el número de tarjeta del rtlog', () => {
    call(
      'POST',
      '/iclock/cdata',
      { SN: tag.serialNumber!, table: 'rtlog' },
      'time=2026-12-27 10:15:25\tpin=0\tcardno=12345678\teventaddr=1\tevent=27\tinoutstatus=0\tverifytype=4\tindex=10\n',
    );
    expect(values).toEqual([{ device: tag.id, value: '12345678' }]);
  });

  test('un equipo que SurPass no conoce no sube nada y se avisa', () => {
    const res = call('POST', '/iclock/cdata', { SN: 'OTRO', table: 'ATTLOG' }, '1\t2026-12-27 10:15:20\t0\t15\n');
    expect(res.status).toBe(200);
    expect(values).toEqual([]);
    expect(unknown).toEqual(['OTRO']);
  });

  test('sin órdenes, al preguntar recibe OK', () => {
    expect(call('GET', '/iclock/getrequest', { SN: sn }).body).toBe('OK');
  });

  test('abrir: le deja la orden de abrir la puerta 1 y termina cuando el equipo avisa que la hizo', async () => {
    const opened = zk.open(face);
    const res = call('GET', '/iclock/getrequest', { SN: sn });
    const m = /^C:(\d+):CONTROL DEVICE 01010105\n$/.exec(res.body);
    expect(m).not.toBeNull();
    expect(call('GET', '/iclock/getrequest', { SN: sn }).body).toBe('OK');
    call('POST', '/iclock/devicecmd', { SN: sn }, `ID=${m![1]}&Return=0&CMD=CONTROL\n`);
    await expect(opened).resolves.toBeUndefined();
  });

  test('si el equipo dice que no pudo, la orden falla con su código', async () => {
    const opened = zk.open(face);
    const id = /^C:(\d+):/.exec(call('GET', '/iclock/getrequest', { SN: sn }).body)![1];
    call('POST', '/iclock/devicecmd', { SN: sn }, `ID=${id}&Return=-1002&CMD=CONTROL`);
    await expect(opened).rejects.toThrow(/-1002/);
  });

  test('si el equipo no vuelve a preguntar a tiempo, la orden falla y no queda pendiente', async () => {
    await expect(zk.open(face)).rejects.toThrow(/no pasó a buscar/);
    expect(call('GET', '/iclock/getrequest', { SN: sn }).body).toBe('OK');
  });

  test('cargar una cara: la persona con su DNI y la foto, y quitarla después', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 7, 7, 0xff, 0xd9]);
    const loading = zk.driver.faces!.upsert(face, { documentNumber: '30111222', fullName: 'Olga Pérez' }, jpeg);
    const lines = call('GET', '/iclock/getrequest', { SN: sn }).body.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^C:\d+:DATA UPDATE USERINFO PIN=30111222\tName=Olga Pérez\tPri=0$/);
    expect(lines[1]).toMatch(
      new RegExp(`^C:\\d+:DATA UPDATE BIOPHOTO PIN=30111222\\tType=9\\tSize=${jpeg.toString('base64').length}\\tContent=${jpeg.toString('base64').replace(/[+/]/g, '\\$&')}\\tFormat=0$`),
    );
    const ids = lines.map((l) => /^C:(\d+):/.exec(l)![1]);
    call('POST', '/iclock/devicecmd', { SN: sn }, ids.map((id) => `ID=${id}&Return=0&CMD=DATA`).join('\n'));
    await expect(loading).resolves.toBeUndefined();

    const removing = zk.driver.faces!.remove(face, '30111222');
    const del = call('GET', '/iclock/getrequest', { SN: sn }).body;
    expect(del).toMatch(/^C:(\d+):DATA DELETE USERINFO PIN=30111222\n$/);
    call('POST', '/iclock/devicecmd', { SN: sn }, `ID=${/^C:(\d+):/.exec(del)![1]}&Return=0&CMD=DATA`);
    await expect(removing).resolves.toBeUndefined();
  });

  test('un nombre con tabulaciones o saltos no rompe la orden', async () => {
    const loading = zk.driver.faces!.upsert(face, { documentNumber: '1', fullName: 'Ana\tMaría\nLópez' }, Buffer.from([1]));
    const first = call('GET', '/iclock/getrequest', { SN: sn }).body.split('\n')[0];
    expect(first).toMatch(/Name=Ana María López\tPri=0$/);
    loading.catch(() => undefined);
  });
});
