import { digestFetch } from '../src/digest';
import { pulseShelly } from '../src/drivers/shelly';
import { FakeServer, digestGate, json } from './fakes';

/**
 * Relé Shelly Pro 1, 2 o 3 cableado al pulsador de cada barrera. Para abrir, el agente prende el
 * canal y le pide al propio Shelly que lo apague solo al segundo (`toggle_after`), así la barrera
 * recibe un pulso aunque el agente se corte en el medio. Con clave, Shelly pide digest SHA-256 con
 * el usuario `admin`.
 */
describe('relé Shelly', () => {
  let shelly: FakeServer;

  afterEach(async () => shelly?.stop());

  test('abre el canal 2 con un pulso: Switch.Set al interruptor 1, encendido, que se apaga solo', async () => {
    shelly = await new FakeServer((_req, res) => json(res, { was_on: false })).start();
    await pulseShelly({ host: '127.0.0.1', port: shelly.port, password: null }, 2, 1);
    expect(shelly.seen).toHaveLength(1);
    const url = new URL(shelly.seen[0].url, shelly.url);
    expect(url.pathname).toBe('/rpc/Switch.Set');
    expect(Object.fromEntries(url.searchParams)).toEqual({ id: '1', on: 'true', toggle_after: '1' });
  });

  test('con clave entra con digest SHA-256 y el usuario admin', async () => {
    const gate = digestGate({ user: 'admin', password: 'clave-del-shelly', realm: 'shellypro3-abc', algorithm: 'SHA-256' });
    shelly = await new FakeServer((req, res) => {
      if (gate(req, res)) json(res, { was_on: false });
    }).start();
    await pulseShelly({ host: '127.0.0.1', port: shelly.port, password: 'clave-del-shelly' }, 1, 1);
    expect(shelly.seen).toHaveLength(2);
    expect(shelly.seen[1].url).toContain('id=0');
  });

  test('con la clave equivocada falla y dice por qué', async () => {
    const gate = digestGate({ user: 'admin', password: 'la-buena', realm: 'shellypro1-x', algorithm: 'SHA-256' });
    shelly = await new FakeServer((req, res) => {
      if (gate(req, res)) json(res, {});
    }).start();
    await expect(pulseShelly({ host: '127.0.0.1', port: shelly.port, password: 'otra' }, 1, 1)).rejects.toThrow(
      /usuario o la clave/,
    );
  });

  test('si el Shelly no contesta, falla sin colgarse', async () => {
    shelly = await new FakeServer(() => undefined).start();
    await expect(
      pulseShelly({ host: '127.0.0.1', port: shelly.port, password: null }, 1, 1, { timeoutMs: 200 }),
    ).rejects.toThrow(/no contestó/);
  });

  test('un canal fuera de 1 a 3 no se manda', async () => {
    shelly = await new FakeServer((_req, res) => json(res, {})).start();
    await expect(pulseShelly({ host: '127.0.0.1', port: shelly.port, password: null }, 4, 1)).rejects.toThrow(/canal/);
    expect(shelly.seen).toHaveLength(0);
  });

  test('digest también sirve con MD5, como Hikvision y Dahua, y con cuerpo', async () => {
    const gate = digestGate({ user: 'soporte', password: 'p4ss', realm: 'IP Camera(12345)', algorithm: 'MD5' });
    shelly = await new FakeServer((req, res) => {
      if (gate(req, res)) json(res, { recibido: req.body.toString() });
    }).start();
    const res = await digestFetch(`${shelly.url}/ISAPI/algo?format=json`, {
      method: 'PUT',
      user: 'soporte',
      password: 'p4ss',
      body: 'hola',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recibido: 'hola' });
  });
});
