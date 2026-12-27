import { INestApplication } from '@nestjs/common';
import { mkdtempSync, writeFileSync } from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { Agent, pushToken } from '../../agent/src/agent';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login } from './helpers';

/**
 * De punta a punta, con la API de verdad y el agente de verdad: una cámara Hikvision de mentira
 * avisa la patente de una vecina, el agente la sube, SurPass decide que entra, registra el
 * ingreso y deja la orden para el relé; el agente le da el pulso al Shelly (de mentira) en el
 * canal de esa barrera.
 */
describe('agente del barrio contra SurPass', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let post: string;
  let apiUrl: string;
  let agent: Agent;
  let shelly: http.Server;
  const pulses: URL[] = [];
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const api = () => request(app.getHttpServer());
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const until = async (check: () => boolean | Promise<boolean>, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error('No pasó a tiempo');
  };

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    apiUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio de punta a punta' });
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      guard: await createUser(db, { role: 'guard', communityId: barrio }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrio, 'Acceso principal');
    [{ id: post }] = await sql('insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrio,
      gate,
      'Guardia principal',
    ]);
    const [{ id: lot }] = await sql('insert into lots (community_id, code) values ($1, $2) returning id', [barrio, '70']);
    const [{ id: person }] = await sql(
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrio, 'Marta Setenta', '30700700'],
    );
    await sql('insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4) returning id', [
      barrio,
      lot,
      person,
      'owner',
    ]);
    await sql('insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4) returning id', [
      barrio,
      lot,
      person,
      'AE700MS',
    ]);
    await api().post(`/communities/${barrio}/shifts`).set(as('guard')).send({ guardPostId: post }).expect(201);

    shelly = http.createServer((req, res) => {
      pulses.push(new URL(req.url ?? '/', 'http://shelly'));
      res.setHeader('Content-Type', 'application/json');
      res.end('{"was_on":false}');
    });
    await new Promise<void>((r) => shelly.listen(0, '127.0.0.1', r));
  });

  afterAll(async () => {
    await agent?.stop();
    await new Promise((r) => shelly.close(r));
    await app.close();
    await db.close();
  });

  test('la cámara lee la patente, SurPass registra el ingreso y el Shelly abre el canal de esa barrera', async () => {
    const device = async (body: Record<string, unknown>) => {
      const res = await api().post(`/communities/${barrio}/devices`).set(as('support')).send({ guardPostId: post, ...body });
      expect(res.status).toBe(201);
      return res.body as { id: string; key: string };
    };
    const relay = await device({
      name: 'Shelly de la entrada',
      brand: 'shelly',
      kind: 'barrier_relay',
      model: 'Shelly Pro 2',
      channelNames: ['Propietarios', 'Visitas'],
      host: '127.0.0.1',
      port: (shelly.address() as AddressInfo).port,
    });
    const camera = await device({ name: 'Cámara propietarios', brand: 'hikvision', kind: 'plate_camera', direction: 'entry' });
    await api()
      .post(`/communities/${barrio}/devices/${camera.id}/relay`)
      .set(as('support'))
      .send({ relayDeviceId: relay.id, relayChannel: 1 })
      .expect(201);

    const dir = mkdtempSync(join(tmpdir(), 'agente-e2e-'));
    writeFileSync(join(dir, 'claves.txt'), `${relay.key}\n${camera.key}\n`);
    agent = new Agent({ apiUrl, keysFile: join(dir, 'claves.txt'), stateDir: dir, port: 0, commandsEveryMs: 50, log: () => undefined });
    await agent.start();

    const res = await fetch(`http://127.0.0.1:${agent.port}/hikvision/${camera.id}/${pushToken(camera.key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml' },
      body: '<EventNotificationAlert><eventType>ANPR</eventType><ANPR><licensePlate>AE 700 MS</licensePlate></ANPR></EventNotificationAlert>',
    });
    expect(res.status).toBe(200);

    await until(() => pulses.length === 1);
    expect(pulses[0].pathname).toBe('/rpc/Switch.Set');
    expect([pulses[0].searchParams.get('id'), pulses[0].searchParams.get('toggle_after')]).toEqual(['0', '1']);

    const movements = await sql<{ full_name: string; method: string; direction: string }>(
      'select full_name, method, direction from movements where full_name = $1',
      ['Marta Setenta'],
    );
    expect(movements).toEqual([{ full_name: 'Marta Setenta', method: 'plate', direction: 'entry' }]);

    // Y en Equipos los dos figuran conectados.
    const listed = await api().get(`/communities/${barrio}/devices`).set(as('support')).expect(200);
    for (const id of [relay.id, camera.id]) {
      expect((listed.body as { id: string; agentOnline: boolean }[]).find((d) => d.id === id)!.agentOnline).toBe(true);
    }
  });
});
