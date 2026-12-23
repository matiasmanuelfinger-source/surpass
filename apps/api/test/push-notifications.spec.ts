import { INestApplication } from '@nestjs/common';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'crypto';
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
 * Avisos con el teléfono bloqueado (Web Push). Quien instaló el panel en su teléfono activa los
 * avisos en ese teléfono; la API le manda uno cuando la guardia le consulta una visita, cuando
 * un vecino avisa una emergencia (a la guardia de turno) y cuando la guardia toma la emergencia
 * (al vecino). Los avisos van cifrados para ese teléfono y firmados con la clave del servidor.
 */
describe('avisos con el teléfono bloqueado', () => {
  let app: INestApplication;
  let db: Database;
  let barrio: string;
  let otroBarrio: string;
  let uf10: string;
  let uf11: string;
  let postId: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  interface Sent {
    url: string;
    headers: Record<string, string>;
    body: Buffer;
  }
  const sent: Sent[] = [];
  /** Lo que responde el servicio de avisos simulado, por dirección. De fábrica, 201. */
  const answers = new Map<string, number | 'error'>();
  const fakePush = (async (url: string | URL, init: RequestInit = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => (headers[key] = value));
    sent.push({ url: String(url), headers, body: Buffer.from(init.body as Uint8Array) });
    const answer = answers.get(String(url)) ?? 201;
    if (answer === 'error') throw new Error('sin conexión');
    return new Response(null, { status: answer });
  }) as typeof fetch;

  /** Un teléfono: sus claves, como las que arma el navegador al suscribirse. */
  interface Phone {
    endpoint: string;
    ecdh: ReturnType<typeof createECDH>;
    auth: Buffer;
  }
  const b64 = (b: Buffer) => b.toString('base64url');
  const newPhone = (service = 'https://fcm.googleapis.com/fcm/send/'): Phone => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return { endpoint: `${service}${unique('tel')}`, ecdh, auth: randomBytes(16) };
  };
  const subscriptionOf = (phone: Phone) => ({
    endpoint: phone.endpoint,
    keys: { p256dh: b64(phone.ecdh.getPublicKey()), auth: b64(phone.auth) },
  });

  /** Descifra un aviso como lo hace el teléfono (RFC 8291, aes128gcm). */
  const decrypt = (phone: Phone, body: Buffer) => {
    const salt = body.subarray(0, 16);
    const idLength = body[20];
    const serverKey = body.subarray(21, 21 + idLength);
    const content = body.subarray(21 + idLength);
    const shared = phone.ecdh.computeSecret(serverKey);
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.ecdh.getPublicKey(), serverKey]);
    const ikm = Buffer.from(hkdfSync('sha256', shared, phone.auth, info, 32));
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(content.subarray(content.length - 16));
    const plain = Buffer.concat([decipher.update(content.subarray(0, content.length - 16)), decipher.final()]);
    expect(plain[plain.length - 1]).toBe(2);
    return JSON.parse(plain.subarray(0, plain.length - 1).toString('utf8')) as Record<string, string>;
  };

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (b = barrio) => `/communities/${b}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(b: string, text: string, params: unknown[] = []) =>
    db.withCommunity(b, async (tx) => (await tx.query<R>(text, params)).rows);
  const subscribe = (who: string, phone: Phone) =>
    api().post('/me/push/subscriptions').set(as(who)).send(subscriptionOf(phone));
  const sentTo = (phone: Phone) => sent.filter((s) => s.url === phone.endpoint);
  /** Los avisos salen después de responder: se espera un momento a que lleguen. */
  const waitFor = async (check: () => boolean, ms = 3000) => {
    const until = Date.now() + ms;
    while (!check() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  };
  /** Espera lo suficiente para afirmar que algo NO llegó. */
  const settle = () => new Promise((r) => setTimeout(r, 300));
  const resident = async (userId: string | null, fullName: string, lotId: string, kind: string, b = barrio) => {
    const [person] = await sql(b, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
      b,
      fullName,
      userId,
    ]);
    await sql(b, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      b,
      lotId,
      person.id,
      kind,
    ]);
  };
  const newLot = async (code: string, b = barrio) =>
    (await sql(b, 'insert into lots (community_id, code) values ($1, $2) returning id', [b, code]))[0].id;
  const consult = (lotId: string, fullName = 'Visita ' + unique('v')) =>
    api()
      .post(`${base()}/consultation-requests`)
      .set(as('guard'))
      .send({ lotId, visitor: { fullName }, category: 'visit' });
  const raise = (who: string, lotId: string) =>
    api().post(`${base()}/emergencies`).set(as(who)).send({ lotId, kind: 'medical' });
  const closeEmergencies = async () => {
    const list = (await api().get(`${base()}/guard/emergencies`).set(as('guard')).expect(200)).body as { id: string; state: string }[];
    for (const e of list) {
      if (e.state === 'open') await api().post(`${base()}/guard/emergencies/${e.id}/acknowledge`).set(as('guard')).send({});
      await api().post(`${base()}/guard/emergencies/${e.id}/close`).set(as('guard')).send({ outcome: 'attended', notes: 'Listo' });
    }
  };

  beforeAll(async () => {
    app = await createTestApp({ pushFetch: fakePush, publicApiUrl: 'https://surpass.test' });
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio de los Avisos' });
    otroBarrio = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    Object.assign(users, {
      owner: await createUser(db, { role: 'owner', communityId: barrio }),
      cohab: await createUser(db, { role: 'cohabitant', communityId: barrio }),
      owner11: await createUser(db, { role: 'owner', communityId: barrio }),
      guard: await createUser(db, { role: 'guard', communityId: barrio }),
      guardOff: await createUser(db, { role: 'guard', communityId: barrio }),
      guardOther: await createUser(db, { role: 'guard', communityId: otroBarrio }),
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.owner.id, 'Olga Titular', uf10, 'owner');
    await resident(users.cohab.id, 'Coni Conviviente', uf10, 'cohabitant');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
    const gate = await createGate(db, barrio, 'Acceso principal');
    [{ id: postId }] = await sql(barrio, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrio,
      gate,
      'Puesto 1',
    ]);
    await api().post(`${base()}/shifts`).set(as('guard')).send({ guardPostId: postId }).expect(201);
    const otherGate = await createGate(db, otroBarrio, 'Otro acceso');
    const [{ id: otherPost }] = await sql(
      otroBarrio,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [otroBarrio, otherGate, 'Puesto del otro'],
    );
    await api().post(`${base(otroBarrio)}/shifts`).set(as('guardOther')).send({ guardPostId: otherPost }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  beforeEach(() => {
    sent.length = 0;
    answers.clear();
  });

  describe('la clave del servidor', () => {
    test('cualquiera con sesión la pide: es la clave pública con que el teléfono reconoce al servidor', async () => {
      const res = await api().get('/me/push').set(as('owner')).expect(200);
      const key = Buffer.from(res.body.publicKey, 'base64url');
      expect(key).toHaveLength(65);
      expect(key[0]).toBe(4);
    });

    test('sale del secreto del servidor: es la misma después de reiniciar', async () => {
      const again = await createTestApp({ pushFetch: fakePush });
      try {
        const token = await login(again, users.guard);
        const a = (await api().get('/me/push').set(as('owner'))).body.publicKey;
        const b = (await request(again.getHttpServer()).get('/me/push').set({ Authorization: `Bearer ${token}` })).body.publicKey;
        expect(b).toBe(a);
      } finally {
        await again.close();
      }
    });

    test('sin sesión no se puede pedir ni suscribir', async () => {
      await api().get('/me/push').expect(401);
      await api().post('/me/push/subscriptions').send(subscriptionOf(newPhone())).expect(401);
    });
  });

  describe('activar los avisos en un teléfono', () => {
    test.each([
      ['de Google (Chrome, Android)', 'https://fcm.googleapis.com/fcm/send/'],
      ['de Apple (iPhone)', 'https://web.push.apple.com/'],
      ['de Mozilla (Firefox)', 'https://updates.push.services.mozilla.com/wpush/v2/'],
      ['de Microsoft (Edge)', 'https://wns2-par02p.notify.windows.com/w/?token='],
    ])('acepta el servicio de avisos %s', async (_name, service) => {
      await subscribe('owner11', newPhone(service)).expect(204);
    });

    test.each([
      ['otro sitio', 'https://intruso.example.com/push/'],
      ['sin cifrar', 'http://fcm.googleapis.com/fcm/send/'],
      ['un nombre que solo empieza igual', 'https://fcm.googleapis.com.intruso.example.com/'],
      ['una dirección interna', 'https://10.0.0.5/push/'],
    ])('rechaza %s: la API solo le habla a los servicios de avisos conocidos', async (_name, service) => {
      const res = await subscribe('owner11', newPhone(service));
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Ese servicio de avisos no es válido.');
    });

    test('rechaza claves que no son de un teléfono', async () => {
      const phone = newPhone();
      const res = await api()
        .post('/me/push/subscriptions')
        .set(as('owner11'))
        .send({ endpoint: phone.endpoint, keys: { p256dh: b64(randomBytes(65)), auth: b64(phone.auth) } });
      expect(res.status).toBe(400);
      const shortAuth = await api()
        .post('/me/push/subscriptions')
        .set(as('owner11'))
        .send({ endpoint: phone.endpoint, keys: { p256dh: b64(phone.ecdh.getPublicKey()), auth: b64(randomBytes(4)) } });
      expect(shortAuth.status).toBe(400);
    });

    test('dice si este teléfono ya tiene los avisos activados', async () => {
      const phone = newPhone();
      const before = await api().get('/me/push').query({ endpoint: phone.endpoint }).set(as('owner11')).expect(200);
      expect(before.body.subscribed).toBe(false);
      await subscribe('owner11', phone).expect(204);
      const after = await api().get('/me/push').query({ endpoint: phone.endpoint }).set(as('owner11')).expect(200);
      expect(after.body.subscribed).toBe(true);
      const someoneElse = await api().get('/me/push').query({ endpoint: phone.endpoint }).set(as('owner')).expect(200);
      expect(someoneElse.body.subscribed).toBe(false);
    });
  });

  describe('consulta de la guardia', () => {
    test('le llega a cada residente de la UF con los avisos activados, cifrado y firmado', async () => {
      const olga = newPhone();
      const coni = newPhone('https://web.push.apple.com/');
      const omar = newPhone();
      await subscribe('owner', olga).expect(204);
      await subscribe('cohab', coni).expect(204);
      await subscribe('owner11', omar).expect(204);

      await consult(uf10, 'Juan Visitante').expect(201);
      await waitFor(() => sentTo(olga).length > 0 && sentTo(coni).length > 0);
      await settle();
      expect(sentTo(omar)).toEqual([]);

      for (const phone of [olga, coni]) {
        const [push] = sentTo(phone);
        expect(push.headers['content-encoding']).toBe('aes128gcm');
        expect(push.headers['urgency']).toBe('high');
        expect(Number(push.headers['ttl'])).toBeGreaterThan(0);
        expect(decrypt(phone, push.body)).toEqual({
          title: 'Consulta de la guardia',
          body: 'Juan Visitante quiere entrar a la UF 10 (Visita). Tocá para responder.',
          url: `/b/${barrio}/inicio`,
          urgent: true,
          tag: expect.stringMatching(/^consulta-/),
        });
      }
    });

    test('la firma del servidor es válida para el servicio al que va', async () => {
      const olga = newPhone('https://web.push.apple.com/');
      await subscribe('owner', olga).expect(204);
      await consult(uf10).expect(201);
      await waitFor(() => sentTo(olga).length > 0);
      const [push] = sentTo(olga);
      const match = /^vapid t=([^,]+), k=(.+)$/.exec(push.headers['authorization']);
      expect(match).not.toBeNull();
      const [, jwt, k] = match as RegExpExecArray;
      expect(k).toBe((await api().get('/me/push').set(as('owner'))).body.publicKey);
      const [header, payload, signature] = jwt.split('.');
      expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      expect(claims.aud).toBe('https://web.push.apple.com');
      expect(claims.sub).toBe('https://surpass.test');
      expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
      expect(claims.exp).toBeLessThanOrEqual(Date.now() / 1000 + 24 * 3600);
      const publicKey = createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: b64(Buffer.from(k, 'base64url').subarray(1, 33)),
          y: b64(Buffer.from(k, 'base64url').subarray(33, 65)),
        },
        format: 'jwk',
      });
      const ok = verify(
        'sha256',
        Buffer.from(`${header}.${payload}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      );
      expect(ok).toBe(true);
    });

    test('si el servicio de avisos falla, la consulta sale igual', async () => {
      const olga = newPhone();
      await subscribe('owner', olga).expect(204);
      answers.set(olga.endpoint, 'error');
      await consult(uf10).expect(201);
    });

    test('un teléfono que el servicio da por desinstalado deja de recibir avisos', async () => {
      const olga = newPhone();
      await subscribe('owner', olga).expect(204);
      answers.set(olga.endpoint, 410);
      await consult(uf10).expect(201);
      await waitFor(() => sentTo(olga).length > 0);
      await settle();
      sent.length = 0;
      await consult(uf10).expect(201);
      await settle();
      expect(sentTo(olga)).toEqual([]);
    });
  });

  describe('emergencias', () => {
    afterEach(closeEmergencies);

    test('el aviso de un vecino le llega a la guardia de turno del barrio, no a la que no tomó turno', async () => {
      const turno = newPhone();
      const libre = newPhone();
      const otro = newPhone();
      await subscribe('guard', turno).expect(204);
      await subscribe('guardOff', libre).expect(204);
      await subscribe('guardOther', otro).expect(204);
      await raise('owner11', uf11).expect(201);
      await waitFor(() => sentTo(turno).length > 0);
      await settle();
      expect(decrypt(turno, sentTo(turno)[0].body)).toEqual({
        title: 'Emergencia en la UF 11',
        body: 'Médica. Avisó Omar Once.',
        url: `/b/${barrio}/guardia`,
        urgent: true,
        tag: expect.stringMatching(/^emergencia-/),
      });
      expect(sentTo(libre)).toEqual([]);
      expect(sentTo(otro)).toEqual([]);
    });

    test('apretar de nuevo no repite el aviso', async () => {
      const turno = newPhone();
      await subscribe('guard', turno).expect(204);
      await raise('owner11', uf11).expect(201);
      await waitFor(() => sentTo(turno).length > 0);
      await raise('owner11', uf11).expect(200);
      await settle();
      expect(sentTo(turno)).toHaveLength(1);
    });

    test('cuando la guardia la toma, le avisa a quien la mandó', async () => {
      const omar = newPhone();
      await subscribe('owner11', omar).expect(204);
      const { id } = (await raise('owner11', uf11).expect(201)).body;
      await api().post(`${base()}/guard/emergencies/${id}/acknowledge`).set(as('guard')).send({}).expect(201);
      await waitFor(() => sentTo(omar).length > 0);
      expect(decrypt(omar, sentTo(omar)[0].body)).toEqual({
        title: 'La guardia va en camino',
        body: 'Tomaron tu aviso de emergencia en la UF 11.',
        url: `/b/${barrio}/emergencia`,
        urgent: true,
        tag: `emergencia-${id}`,
      });
    });
  });

  describe('apagar los avisos', () => {
    test('desde el teléfono, deja de recibirlos', async () => {
      const olga = newPhone();
      await subscribe('owner', olga).expect(204);
      await api().post('/me/push/subscriptions/remove').set(as('owner')).send({ endpoint: olga.endpoint }).expect(204);
      await consult(uf10).expect(201);
      await settle();
      expect(sentTo(olga)).toEqual([]);
    });

    test('nadie apaga los avisos del teléfono de otro', async () => {
      const olga = newPhone();
      await subscribe('owner', olga).expect(204);
      await api().post('/me/push/subscriptions/remove').set(as('owner11')).send({ endpoint: olga.endpoint }).expect(204);
      await consult(uf10).expect(201);
      await waitFor(() => sentTo(olga).length > 0);
      expect(sentTo(olga)).toHaveLength(1);
    });

    test('al salir del panel en ese teléfono, deja de recibirlos', async () => {
      const coni = users.cohab;
      const token = await login(app, coni);
      const phone = newPhone();
      await api().post('/me/push/subscriptions').set({ Authorization: `Bearer ${token}` }).send(subscriptionOf(phone)).expect(204);
      await api().post('/auth/logout').set({ Authorization: `Bearer ${token}` }).expect(204);
      await consult(uf10).expect(201);
      await settle();
      expect(sentTo(phone)).toEqual([]);
    });

    test('al cerrar todas las sesiones, se apagan en todos sus teléfonos', async () => {
      const user = await createUser(db, { role: 'owner', communityId: barrio });
      await resident(user.id, 'Pepe Cerrado', uf10, 'owner');
      const token = await login(app, user);
      const phone = newPhone();
      await api().post('/me/push/subscriptions').set({ Authorization: `Bearer ${token}` }).send(subscriptionOf(phone)).expect(204);
      await api().post('/auth/logout-all').set({ Authorization: `Bearer ${token}` }).expect(204);
      await consult(uf10).expect(201);
      await settle();
      expect(sentTo(phone)).toEqual([]);
    });

    test('si otra persona ingresa en el mismo teléfono y los activa, los avisos pasan a ser de ella', async () => {
      const phone = newPhone();
      await subscribe('owner', phone).expect(204);
      await subscribe('owner11', phone).expect(204);
      await consult(uf10).expect(201);
      await settle();
      expect(sentTo(phone)).toEqual([]);
    });
  });
});
