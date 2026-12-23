import { INestApplication } from '@nestjs/common';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'crypto';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { AnnouncementNotices } from '../src/push/announcement-notices';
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

type Body = Record<string, unknown>;

/**
 * Avisos al teléfono de todos los días: paquete en la guardia, respuesta a un pedido, comunicado,
 * expensas del mes, pago informado revisado, reserva revisada o cancelada, horario de la lista de
 * espera, votación nueva y actas. Le llegan solo a quien corresponde (residentes vigentes de la UF
 * o del barrio), cada uno puede apagar los que no quiere, y no avisan si el cambio no se guardó.
 */
describe('avisos al teléfono de todos los días', () => {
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
  const fakePush = (async (url: string | URL, init: RequestInit = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => (headers[key] = value));
    sent.push({ url: String(url), headers, body: Buffer.from(init.body as Uint8Array) });
    return new Response(null, { status: 201 });
  }) as typeof fetch;

  interface Phone {
    endpoint: string;
    ecdh: ReturnType<typeof createECDH>;
    auth: Buffer;
  }
  const phones: Record<string, Phone> = {};
  const b64 = (b: Buffer) => b.toString('base64url');
  const newPhone = (): Phone => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return { endpoint: `https://fcm.googleapis.com/fcm/send/${unique('tel')}`, ecdh, auth: randomBytes(16) };
  };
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
    return JSON.parse(plain.subarray(0, plain.length - 1).toString('utf8')) as Record<string, unknown>;
  };

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (b = barrio) => `/communities/${b}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = [], b = barrio) =>
    db.withCommunity(b, async (tx) => (await tx.query<R>(text, params)).rows);
  const post = (who: string, path: string, body: Body = {}) => api().post(`${base()}/${path}`).set(as(who)).send(body);
  /** Lo que le llegó a cada uno, descifrado. */
  const received = (who: string) =>
    sent
      .filter((s) => s.url === phones[who].endpoint)
      .map((s) => ({ ...decrypt(phones[who], s.body), headers: s.headers }) as Record<string, unknown> & { headers: Record<string, string> });
  const waitFor = async (check: () => boolean, ms = 3000) => {
    const until = Date.now() + ms;
    while (!check() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));
  const newLot = async (code: string, b = barrio) =>
    (await sql('insert into lots (community_id, code) values ($1, $2) returning id', [b, code], b))[0].id;
  const resident = async (who: string, role: string, fullName: string, lotId: string | null, b = barrio) => {
    users[who] = await createUser(db, { role: role as NonNullable<NonNullable<Parameters<typeof createUser>[1]>['role']>, communityId: b });
    if (lotId) {
      const [person] = await sql(
        'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
        [b, fullName, users[who].id],
        b,
      );
      await sql(
        'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)',
        [b, lotId, person.id, role],
        b,
      );
    }
    tokens[who] = await login(app, users[who]);
    phones[who] = newPhone();
    await api()
      .post('/me/push/subscriptions')
      .set(as(who))
      .send({ endpoint: phones[who].endpoint, keys: { p256dh: b64(phones[who].ecdh.getPublicKey()), auth: b64(phones[who].auth) } })
      .expect(204);
  };
  let dayOffset = 3;
  const nextDay = () => addDays(localToday(), dayOffset++);
  let month = 0;
  const nextPeriod = () => `2031-${String(++month).padStart(2, '0')}`;

  beforeAll(async () => {
    app = await createTestApp({ pushFetch: fakePush, publicApiUrl: 'https://surpass.test' });
    db = appDatabase();
    barrio = await createCommunity(db, { name: 'Barrio de los Avisos Diarios' });
    otroBarrio = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    const uf90 = await newLot('90', otroBarrio);
    await resident('olga', 'owner', 'Olga Diez', uf10);
    await resident('coni', 'cohabitant', 'Coni Diez', uf10);
    await resident('omar', 'owner', 'Omar Once', uf11);
    await resident('lejano', 'owner', 'Luis Lejano', uf90, otroBarrio);
    await resident('guard', 'guard', '', null);
    await resident('admin', 'community_admin', '', null);
    const gate = await createGate(db, barrio, 'Acceso principal');
    [{ id: postId }] = await sql('insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrio,
      gate,
      'Puesto 1',
    ]);
    await post('guard', 'shifts', { guardPostId: postId }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  beforeEach(async () => {
    sent.length = 0;
    await db.query('delete from push_muted_topics where user_id = any($1::uuid[])', [Object.values(users).map((u) => u.id)]);
  });

  describe('paquetes', () => {
    test('al recibirlo la guardia, le llega a los residentes de esa UF y a nadie más', async () => {
      await post('guard', 'parcels', { lotId: uf10, recipientName: 'Olga Diez', carrier: 'Correo Argentino' }).expect(201);
      await waitFor(() => received('olga').length > 0 && received('coni').length > 0);
      await settle();
      expect(received('olga')).toEqual([
        expect.objectContaining({
          title: 'Llegó un paquete',
          body: 'Un paquete de Correo Argentino para Olga Diez. Retiralo en la guardia.',
          url: `/b/${barrio}/mis-paquetes`,
          urgent: false,
        }),
      ]);
      expect(received('coni')).toHaveLength(1);
      expect(received('omar')).toHaveLength(0);
      expect(received('guard')).toHaveLength(0);
      expect(received('lejano')).toHaveLength(0);
    });

    test('un aviso de todos los días no es urgente y lo guardan hasta un día si el teléfono está apagado', async () => {
      await post('guard', 'parcels', { lotId: uf11, recipientName: 'Omar Once', pieces: 3 }).expect(201);
      await waitFor(() => received('omar').length > 0);
      const [notice] = received('omar');
      expect(notice.body).toBe('3 bultos para Omar Once. Retiralo en la guardia.');
      expect(notice.headers).toMatchObject({ urgency: 'normal', ttl: '86400' });
      expect(notice).not.toHaveProperty('topic');
    });
  });

  describe('qué avisos recibe cada uno', () => {
    test('arranca con todos y apaga los que no quiere, en todos sus teléfonos', async () => {
      const before = await api().get('/me/push').set(as('olga')).expect(200);
      expect(before.body.mutedTopics).toEqual([]);
      const res = await api().put('/me/push/topics').set(as('olga')).send({ muted: ['parcels', 'polls'] }).expect(200);
      expect(res.body.mutedTopics).toEqual(['parcels', 'polls']);
      await post('guard', 'parcels', { lotId: uf10, recipientName: 'Olga Diez' }).expect(201);
      await waitFor(() => received('coni').length > 0);
      await settle();
      expect(received('olga')).toHaveLength(0);
    });

    test('la consulta de la guardia no se apaga', async () => {
      await api().put('/me/push/topics').set(as('olga')).send({ muted: ['parcels', 'requests', 'announcements', 'fees', 'bookings', 'polls', 'infractions'] }).expect(200);
      await post('guard', 'consultation-requests', { lotId: uf10, visitor: { fullName: 'Juan Visita' }, category: 'visit' }).expect(201);
      await waitFor(() => received('olga').length > 0);
      expect(received('olga')[0]).toMatchObject({ title: 'Consulta de la guardia', urgent: true });
      expect(received('olga')[0].headers).toMatchObject({ urgency: 'high' });
    });

    test('rechaza un tema que no existe', async () => {
      const res = await api().put('/me/push/topics').set(as('olga')).send({ muted: ['consultas'] });
      expect(res.status).toBe(400);
    });

    test('sin sesión no se cambian', async () => {
      await api().put('/me/push/topics').send({ muted: [] }).expect(401);
    });
  });

  describe('pedidos y reclamos', () => {
    const open = async () =>
      (
        await post('olga', 'requests', {
          lotId: uf10,
          category: 'maintenance',
          title: 'Pérdida de agua en la vereda',
          description: 'Sale agua de la tapa del medidor',
        }).expect(201)
      ).body as { id: string };

    test('cuando la administración contesta, le llega a quien lo abrió con el estado nuevo', async () => {
      const req = await open();
      await post('admin', `requests/${req.id}/updates`, { message: 'Mañana va el plomero.', status: 'in_progress' }).expect(201);
      await waitFor(() => received('olga').length > 0);
      await settle();
      expect(received('olga')).toEqual([
        expect.objectContaining({
          title: 'Te respondieron (en curso)',
          body: '«Pérdida de agua en la vereda»: Mañana va el plomero.',
          url: `/b/${barrio}/pedidos/${req.id}`,
        }),
      ]);
      expect(received('coni')).toHaveLength(0);
    });

    test('lo que escribe el vecino no le avisa a nadie', async () => {
      const req = await open();
      await post('coni', `requests/${req.id}/updates`, { message: 'Sigue perdiendo.' }).expect(201);
      await settle();
      expect(sent).toHaveLength(0);
    });

    test('si el mensaje no se guarda (pedido cerrado), no avisa', async () => {
      const req = await open();
      await post('admin', `requests/${req.id}/updates`, { message: 'Listo.', status: 'resolved' }).expect(201);
      await waitFor(() => received('olga').length > 0);
      sent.length = 0;
      await post('admin', `requests/${req.id}/updates`, { message: 'Otra cosa.' }).expect(409);
      await settle();
      expect(sent).toHaveLength(0);
    });
  });

  describe('comunicados', () => {
    test('uno de ahora le llega a cada residente del barrio, no a la guardia ni a otro barrio', async () => {
      await post('admin', 'announcements', { title: 'Corte de agua', body: 'El jueves de 9 a 12 no habrá agua.' }).expect(201);
      await waitFor(() => received('olga').length > 0 && received('omar').length > 0 && received('coni').length > 0);
      await settle();
      expect(received('omar')[0]).toMatchObject({
        title: 'Comunicado: Corte de agua',
        body: 'El jueves de 9 a 12 no habrá agua.',
        url: `/b/${barrio}/comunicados`,
      });
      expect(received('guard')).toHaveLength(0);
      expect(received('admin')).toHaveLength(0);
      expect(received('lejano')).toHaveLength(0);
    });

    /** Un comunicado programado cuya hora acaba de llegar (se graba directo, con la hora ya pasada). */
    const dueNow = async (title: string) =>
      (
        await sql(
          `insert into announcements (community_id, author_user_id, author_name, title, body, created_at, publish_at)
           values ($1, $2, 'Administración', $3, 'Se fumiga el parque.', now() - interval '1 hour', now() - interval '1 minute')
           returning id`,
          [barrio, users.admin.id, title],
        )
      )[0].id;

    test('uno programado no avisa antes de su hora', async () => {
      await post('admin', 'announcements', {
        title: 'Más adelante',
        body: 'Todavía no.',
        publishAt: new Date(Date.now() + 3_600_000).toISOString(),
      }).expect(201);
      await app.get(AnnouncementNotices).sweep();
      await settle();
      expect(sent).toHaveLength(0);
    });

    test('uno programado avisa cuando llega su hora, una sola vez', async () => {
      await dueNow('Fumigación');
      const notices = app.get(AnnouncementNotices);
      await notices.sweep();
      await waitFor(() => received('omar').length > 0);
      expect(received('omar')[0]).toMatchObject({ title: 'Comunicado: Fumigación' });
      sent.length = 0;
      await notices.sweep();
      await settle();
      expect(sent).toHaveLength(0);
    });

    test('uno programado que se retiró antes de su hora no avisa', async () => {
      const id = await dueNow('Se suspende');
      await sql(
        `insert into announcement_withdrawals (announcement_id, community_id, withdrawn_by_user_id, withdrawn_by_name)
         values ($1, $2, $3, 'Administración')`,
        [id, barrio, users.admin.id],
      );
      await app.get(AnnouncementNotices).sweep();
      await settle();
      expect(sent).toHaveLength(0);
    });
  });

  describe('expensas', () => {
    test('al liquidar el mes, le llega a los residentes de cada UF liquidada', async () => {
      const period = nextPeriod();
      await post('admin', 'fees/periods', { period, dueDate: `${period}-10`, items: [{ lotId: uf10, amount: 85000 }] }).expect(201);
      await waitFor(() => received('olga').length > 0);
      await settle();
      expect(received('olga')[0]).toMatchObject({
        title: `Expensas ${period.slice(5)}/${period.slice(0, 4)}`,
        body: `Ya está la liquidación del mes. Vence el 10/${period.slice(5)}/${period.slice(0, 4)}.`,
        url: `/b/${barrio}/expensas`,
      });
      expect(received('omar')).toHaveLength(0);
    });

    test('quien informó un pago se entera si lo aceptan o lo rechazan', async () => {
      const today = localToday();
      const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64')}`;
      const inform = async () =>
        (await post('coni', 'fees/payment-reports', { lotId: uf10, amount: 1234.5, paidOn: today, method: 'transfer', file: pdf }).expect(201))
          .body as { id: string };
      const a = await inform();
      await post('admin', `fees/payment-reports/${a.id}/accept`).expect(201);
      await waitFor(() => received('coni').length > 0);
      expect(received('coni')[0]).toMatchObject({
        title: 'Aceptaron tu pago informado',
        body: 'Ya figura en la cuenta de la UF: $ 1.234,50.',
      });
      sent.length = 0;
      const b = await inform();
      await post('admin', `fees/payment-reports/${b.id}/reject`, { reason: 'El comprobante no se lee.' }).expect(201);
      await waitFor(() => received('coni').length > 0);
      await settle();
      expect(received('coni')[0]).toMatchObject({
        title: 'Rechazaron tu pago informado',
        body: '$ 1.234,50. Motivo: El comprobante no se lee.',
      });
      expect(received('olga')).toHaveLength(0);
    });
  });

  describe('reservas', () => {
    let salon: string;
    beforeAll(async () => {
      const res = await post('admin', 'amenities', {
        name: 'Salón ' + unique('s'),
        opensAt: '09:00',
        closesAt: '23:00',
        requiresApproval: true,
        maxUpcomingPerLot: 10,
      }).expect(201);
      salon = res.body.id;
    });
    const book = async (who: string, lotId: string, date: string) =>
      (await post(who, `amenities/${salon}/bookings`, { lotId, date, from: '10:00', until: '12:00' }).expect(201)).body as {
        id: string;
      };

    test('quien reservó se entera cuando la aprueban', async () => {
      const date = nextDay();
      const b = await book('olga', uf10, date);
      await post('admin', `bookings/${b.id}/approve`).expect(201);
      await waitFor(() => received('olga').length > 0);
      await settle();
      expect(received('olga')).toEqual([
        expect.objectContaining({
          title: 'Aprobaron tu reserva',
          body: expect.stringMatching(/^Salón .+, \d\d\/\d\d 10:00\. Ya está confirmada\.$/),
          url: `/b/${barrio}/reservas`,
        }),
      ]);
      expect(received('coni')).toHaveLength(0);
    });

    test('al rechazarla, se entera con el motivo y el horario pasa al primero de la lista de espera, que también se entera', async () => {
      const date = nextDay();
      const b = await book('olga', uf10, date);
      await post('omar', `amenities/${salon}/waitlist`, { lotId: uf11, date, from: '10:00', until: '12:00' }).expect(201);
      await post('admin', `bookings/${b.id}/reject`, { reason: 'El salón está en obra.' }).expect(201);
      await waitFor(() => received('olga').length > 0 && received('omar').length > 0);
      expect(received('olga')[0]).toMatchObject({ title: 'Rechazaron tu reserva', body: expect.stringMatching(/Motivo: El salón está en obra\.$/) });
      expect(received('omar')[0]).toMatchObject({
        title: 'Se liberó el horario que esperabas',
        body: expect.stringMatching(/Ya es tu reserva \(de la lista de espera\)\.$/),
      });
    });

    test('si la cancela la administración se entera; si la cancela el vecino, no se avisa a sí mismo', async () => {
      const b = await book('olga', uf10, nextDay());
      await post('admin', `bookings/${b.id}/cancel`, { reason: 'Corte de luz.' }).expect(201);
      await waitFor(() => received('olga').length > 0);
      expect(received('olga')[0]).toMatchObject({ title: 'Cancelaron tu reserva' });
      sent.length = 0;
      const c = await book('olga', uf10, nextDay());
      await post('olga', `bookings/${c.id}/cancel`).expect(201);
      await settle();
      expect(sent).toHaveLength(0);
    });
  });

  describe('votaciones', () => {
    test('una nueva le llega a cada residente del barrio', async () => {
      await post('admin', 'polls', {
        title: '¿Techamos la pileta?',
        description: 'Presupuesto en la administración.',
        kind: 'per_unit',
        options: ['Sí', 'No'],
        closesAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      }).expect(201);
      await waitFor(() => received('olga').length > 0 && received('omar').length > 0 && received('coni').length > 0);
      expect(received('omar')[0]).toMatchObject({
        title: 'Nueva votación',
        body: expect.stringMatching(/^«¿Techamos la pileta\?»\. Se puede votar hasta el \d\d\/\d\d \d\d:\d\d\.$/),
        url: `/b/${barrio}/votaciones`,
      });
      expect(received('guard')).toHaveLength(0);
    });
  });

  describe('infracciones', () => {
    test('el acta y su resolución le llegan a los residentes de la UF', async () => {
      const res = await post('guard', 'infractions', {
        lotId: uf11,
        occurredAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        category: 'noise',
        description: 'Música fuerte después de la medianoche',
        place: 'Frente a la UF',
      }).expect(201);
      await waitFor(() => received('omar').length > 0);
      await settle();
      expect(received('omar')[0]).toMatchObject({
        title: 'Acta a la UF 11',
        url: `/b/${barrio}/infracciones/${res.body.id}`,
      });
      expect(received('olga')).toHaveLength(0);
      sent.length = 0;
      await post('admin', `infractions/${res.body.id}/decision`, { outcome: 'fined', fineAmount: 50000, reason: 'Reincidente.' }).expect(201);
      await waitFor(() => received('omar').length > 0);
      expect(received('omar')[0]).toMatchObject({
        title: 'Resolvieron el acta de la UF 11',
        body: 'Multa de $ 50.000: pasa a la cuenta de expensas de la UF.',
      });
    });
  });

  describe('alquiler', () => {
    test('mientras rige un alquiler, el propietario no recibe los avisos de la UF', async () => {
      const uf20 = await newLot('20');
      await resident('dueno20', 'owner', 'Dora Dueña', uf20);
      await resident('inqui20', 'tenant', 'Iván Inquilino', uf20);
      await post('guard', 'parcels', { lotId: uf20, recipientName: 'Iván Inquilino' }).expect(201);
      await waitFor(() => received('inqui20').length > 0);
      await settle();
      expect(received('dueno20')).toHaveLength(0);
    });
  });
});
