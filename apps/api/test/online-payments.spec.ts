import { createHmac } from 'crypto';
import { AddressInfo } from 'net';
import { IncomingMessage, Server, ServerResponse, createServer } from 'http';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createOrganization,
  createTestApp,
  createUser,
  login,
} from './helpers';

/**
 * Cobro de expensas en línea. La administración carga las credenciales de Mercado Pago del barrio
 * (o, para probar sin cuenta, el cobro simulado). El vecino paga el saldo de su UF: SurPass arma el
 * pago en Mercado Pago y, cuando llega el aviso firmado de que se aprobó, lo anota solo en la
 * cuenta de la UF, una sola vez. Acá Mercado Pago es un servidor de mentira que habla igual.
 */
describe('cobro de expensas en línea', () => {
  let app: INestApplication;
  let db: Database;
  let mp: Server;
  let mpUrl: string;
  let barrioA: string;
  let barrioS: string;
  let uf10: string;
  let uf11: string;
  let ufS: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const PUBLIC_API = 'https://surpass.example';
  const TOKEN = 'TEST-1234567890-token-del-barrio';
  const SECRET = 'clave-de-los-avisos-de-mercado-pago';

  // Lo que el Mercado Pago de mentira recibió y los pagos que conoce.
  const preferences: { auth: string | undefined; body: Record<string, unknown> }[] = [];
  const payments = new Map<string, Record<string, unknown>>();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  type Body = Record<string, unknown>;
  const post = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/${path}`)
      .set(as(who))
      .send(body);
  const put = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
    api()
      .put(`${base(barrio)}/${path}`)
      .set(as(who))
      .send(body);
  const get = (who: string, path: string, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/${path}`)
      .set(as(who));
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const auditOf = (barrio: string, action: string) =>
    sql<{ detail: Record<string, unknown> }>(
      barrio,
      'select detail from audit_log where community_id = $1 and action = $2 order by id',
      [barrio, action],
    );
  const balanceOf = async (lotId: string, barrio = barrioA) =>
    (await get('adminA', `fees/lots/${lotId}`, barrio).expect(200)).body.balance as number;
  let month = 0;
  const owe = async (lotId: string, amount: number, barrio = barrioA) => {
    month += 1;
    const period = `2031-${String(month).padStart(2, '0')}`;
    await post(
      'adminA',
      'fees/periods',
      { period, dueDate: `${period}-10`, items: [{ lotId, amount }] },
      barrio,
    ).expect(201);
  };
  /** El aviso de Mercado Pago, firmado como lo firma Mercado Pago. */
  const notify = (paymentId: string, opts: { secret?: string; barrio?: string; requestId?: string } = {}) => {
    const ts = String(Date.now());
    const requestId = opts.requestId ?? `req-${paymentId}-${ts}`;
    const v1 = createHmac('sha256', opts.secret ?? SECRET)
      .update(`id:${paymentId.toLowerCase()};request-id:${requestId};ts:${ts};`)
      .digest('hex');
    return api()
      .post(`/public/payments/mercadopago/${opts.barrio ?? barrioA}?data.id=${paymentId}&type=payment`)
      .set('x-signature', `ts=${ts},v1=${v1}`)
      .set('x-request-id', requestId)
      .send({ action: 'payment.updated', type: 'payment', data: { id: paymentId } });
  };
  const checkout = (who: string, lotId: string, barrio = barrioA) =>
    post(who, 'fees/checkout', { lotId, returnTo: 'http://panel.local:3001' }, barrio);
  let paymentSeq = 9000;
  const mpPayment = (intentId: string, amount: number, status = 'approved') => {
    paymentSeq += 1;
    const id = String(paymentSeq);
    payments.set(id, {
      id: Number(id),
      status,
      external_reference: intentId,
      transaction_amount: amount,
      currency_id: 'ARS',
    });
    return id;
  };

  beforeAll(async () => {
    mp = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.headers.authorization !== `Bearer ${TOKEN}`) {
          res.statusCode = 401;
          res.end(JSON.stringify({ message: 'invalid access token' }));
          return;
        }
        if (req.method === 'POST' && req.url === '/checkout/preferences') {
          const body = JSON.parse(raw);
          preferences.push({ auth: req.headers.authorization, body });
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              id: `pref-${preferences.length}`,
              init_point: `https://mp.example/checkout/${preferences.length}`,
            }),
          );
          return;
        }
        const match = req.url?.match(/^\/v1\/payments\/(\d+)$/);
        if (req.method === 'GET' && match && payments.has(match[1])) {
          res.end(JSON.stringify(payments.get(match[1])));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'not found' }));
      });
    });
    await new Promise<void>((resolve) => mp.listen(0, '127.0.0.1', resolve));
    mpUrl = `http://127.0.0.1:${(mp.address() as AddressInfo).port}`;
    app = await createTestApp({ publicApiUrl: PUBLIC_API, mercadoPagoApiUrl: mpUrl, paymentsSimulator: true });
    db = appDatabase();
    // La administradora de la organización administra los dos barrios.
    const org = await createOrganization(db);
    barrioA = await createCommunity(db, { name: 'Barrio que cobra', organizationId: org });
    barrioS = await createCommunity(db, { name: 'Barrio de prueba', organizationId: org });
    const lot = async (barrio: string, code: string) =>
      (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
    uf10 = await lot(barrioA, '10');
    uf11 = await lot(barrioA, '11');
    ufS = await lot(barrioS, '1');
    Object.assign(users, {
      adminA: await createUser(db, { role: 'org_admin', organizationId: org }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      ownerS: await createUser(db, { role: 'owner', communityId: barrioS }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const resident = async (barrio: string, userId: string, lotId: string) => {
      const [person] = await sql(
        barrio,
        'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
        [barrio, 'Vecina de Prueba', userId],
      );
      await sql(barrio, "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')", [
        barrio,
        lotId,
        person.id,
      ]);
    };
    await resident(barrioA, users.ownerA.id, uf10);
    await resident(barrioA, users.owner11.id, uf11);
    await resident(barrioS, users.ownerS.id, ufS);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await new Promise((resolve) => mp.close(resolve));
  });

  describe('configurar el cobro', () => {
    test('el barrio todavía no cobra en línea: el vecino no puede pagar', async () => {
      await owe(uf10, 1000);
      const res = await checkout('ownerA', uf10);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El barrio todavía no cobra en línea.');
      expect((await get('adminA', 'fees/online').expect(200)).body).toMatchObject({ provider: null });
    });

    test('la administración carga las credenciales de Mercado Pago, que no vuelven a mostrarse', async () => {
      const res = await put('adminA', 'fees/online', {
        provider: 'mercadopago',
        accessToken: TOKEN,
        webhookSecret: SECRET,
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        provider: 'mercadopago',
        tokenHint: '…rrio',
        webhookUrl: `${PUBLIC_API}/public/payments/mercadopago/${barrioA}`,
        simulatorAvailable: true,
      });
      expect(JSON.stringify((await get('adminA', 'fees/online').expect(200)).body)).not.toContain(TOKEN);
      const [stored] = await sql<{ blob: string }>(
        barrioA,
        "select encode(access_token_enc, 'escape') || encode(webhook_secret_enc, 'escape') as blob from online_payment_settings",
      );
      expect(stored.blob).not.toContain(TOKEN);
      expect(stored.blob).not.toContain(SECRET);
      const audit = await auditOf(barrioA, 'fees.online_settings');
      expect(audit.at(-1)?.detail).toEqual({ provider: 'mercadopago' });
    });

    test.each([
      [{ provider: 'mercadopago', accessToken: '', webhookSecret: SECRET }, 'Pegá el access token de Mercado Pago.'],
      [{ provider: 'mercadopago', accessToken: TOKEN }, 'Pegá la clave secreta de los avisos.'],
      [{ provider: 'tarjeta' }, null],
    ])('rechaza una configuración incompleta: %j', async (body, message) => {
      const res = await put('adminA', 'fees/online', body);
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('configura solo la administración: ni el personal ni los vecinos', async () => {
      for (const who of ['staffA', 'ownerA']) {
        await put(who, 'fees/online', { provider: 'simulator' }).expect(403);
        await get(who, 'fees/online').expect(403);
      }
    });

    test('sin dirección pública ni simulador, no se puede configurar', async () => {
      const bare = await createTestApp({ mercadoPagoApiUrl: mpUrl });
      try {
        const send = (body: Body) =>
          request(bare.getHttpServer())
            .put(`${base(barrioS)}/fees/online`)
            .set(as('adminA'))
            .send(body);
        const real = await send({ provider: 'mercadopago', accessToken: TOKEN, webhookSecret: SECRET });
        expect(real.status).toBe(409);
        expect(real.body.message).toBe(
          'Para cobrar con Mercado Pago, SurPass tiene que estar publicado en internet: falta su dirección pública.',
        );
        const sim = await send({ provider: 'simulator' });
        expect(sim.status).toBe(409);
        expect(sim.body.message).toBe('El cobro simulado está apagado en esta instalación.');
      } finally {
        await bare.close();
      }
    });
  });

  describe('pagar con Mercado Pago', () => {
    test('el vecino sabe si su barrio cobra en línea, sin ver las credenciales', async () => {
      const res = await get('ownerA', 'fees/online/available').expect(200);
      expect(res.body).toEqual({ provider: 'mercadopago' });
      await get('staffA', 'fees/online/available').expect(403);
    });

    test('el vecino paga el saldo de su UF: SurPass arma el pago en Mercado Pago', async () => {
      const balance = await balanceOf(uf10);
      const res = await checkout('ownerA', uf10);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        amount: balance,
        checkoutUrl: expect.stringMatching(/^https:\/\/mp\.example\/checkout\/\d+$/),
      });
      const sent = preferences.at(-1)!;
      expect(sent.auth).toBe(`Bearer ${TOKEN}`);
      expect(sent.body).toMatchObject({
        external_reference: res.body.intentId,
        notification_url: `${PUBLIC_API}/public/payments/mercadopago/${barrioA}`,
        items: [
          expect.objectContaining({
            quantity: 1,
            unit_price: balance,
            currency_id: 'ARS',
            title: 'Expensas de la UF 10',
          }),
        ],
        back_urls: expect.objectContaining({
          success: `http://panel.local:3001/b/${barrioA}/expensas?pago=${res.body.intentId}`,
        }),
      });
      expect((await auditOf(barrioA, 'fee.checkout')).at(-1)?.detail).toMatchObject({
        intentId: res.body.intentId,
        lotId: uf10,
        amount: balance,
      });
    });

    test('cuando llega el aviso firmado de un pago aprobado, se anota solo y una sola vez', async () => {
      const balance = await balanceOf(uf10);
      const { intentId } = (await checkout('ownerA', uf10).expect(201)).body;
      const paymentId = mpPayment(intentId, balance);
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf10)).toBe(0);
      const entry = (await get('adminA', `fees/lots/${uf10}`).expect(200)).body.entries[0];
      expect(entry).toMatchObject({
        kind: 'payment',
        method: 'mercadopago',
        amount: -balance,
        reference: `Mercado Pago ${paymentId}`,
      });
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf10)).toBe(0);
      expect(
        (await auditOf(barrioA, 'fee.online_payment')).filter((a) => a.detail.paymentId === paymentId),
      ).toHaveLength(1);
      expect((await get('ownerA', `fees/checkout/${intentId}`).expect(200)).body).toMatchObject({
        paid: true,
        lotCode: '10',
      });
    });

    test('si el vecino paga dos veces el mismo pago, entran los dos y le queda saldo a favor', async () => {
      await owe(uf10, 700);
      const { intentId, amount } = (await checkout('ownerA', uf10).expect(201)).body;
      const first = mpPayment(intentId, amount);
      const second = mpPayment(intentId, amount);
      await notify(first).expect(200);
      await notify(second).expect(200);
      await notify(second).expect(200);
      expect(await balanceOf(uf10)).toBe(-amount);
      const pays = (await get('adminA', `fees/lots/${uf10}`).expect(200)).body.entries.filter(
        (e: { reference: string | null }) => e.reference?.startsWith('Mercado Pago'),
      );
      expect(pays.map((e: { reference: string }) => e.reference)).toEqual(
        expect.arrayContaining([`Mercado Pago ${first}`, `Mercado Pago ${second}`]),
      );
      // Se deja la UF en cero para lo que sigue.
      await post(
        'adminA',
        'fees/entries/' +
          pays.find((e: { reference: string }) => e.reference === `Mercado Pago ${second}`).id +
          '/reverse',
        {
          reason: 'Pagó dos veces: se le devolvió el segundo pago',
        },
      ).expect(201);
      expect(await balanceOf(uf10)).toBe(0);
    });

    test('un aviso con otra firma no anota nada', async () => {
      await owe(uf11, 5000);
      const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
      const paymentId = mpPayment(intentId, amount);
      await notify(paymentId, { secret: 'otra-clave' }).expect(401);
      await api()
        .post(`/public/payments/mercadopago/${barrioA}?data.id=${paymentId}&type=payment`)
        .send({ type: 'payment', data: { id: paymentId } })
        .expect(401);
      expect(await balanceOf(uf11)).toBe(amount);
    });

    test('un pago pendiente, rechazado o por otro monto no se anota', async () => {
      const before = await balanceOf(uf11);
      const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
      for (const [value, status] of [
        [amount, 'pending'],
        [amount, 'rejected'],
        [amount - 1, 'approved'],
      ] as const) {
        await notify(mpPayment(intentId, value, status)).expect(200);
      }
      expect(await balanceOf(uf11)).toBe(before);
    });

    test('un aviso de un pago de otro barrio no se anota en este', async () => {
      const before = await balanceOf(uf11);
      const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
      // El aviso llega por la dirección del barrio de prueba, que no tiene ese pago.
      await put(
        'adminA',
        'fees/online',
        { provider: 'mercadopago', accessToken: TOKEN, webhookSecret: SECRET },
        barrioS,
      ).expect(200);
      await notify(mpPayment(intentId, amount), { barrio: barrioS }).expect(200);
      expect(await balanceOf(uf11)).toBe(before);
      await put('adminA', 'fees/online', { provider: 'simulator' }, barrioS).expect(200);
    });

    test('si Mercado Pago devuelve el pago o hay un contracargo, el pago se anula solo, una vez', async () => {
      for (const [status, reason] of [
        ['refunded', 'Mercado Pago devolvió el pago.'],
        ['charged_back', 'Mercado Pago informó un contracargo.'],
      ] as const) {
        await owe(uf11, 3000);
        const before = await balanceOf(uf11);
        const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
        const paymentId = mpPayment(intentId, amount);
        await notify(paymentId).expect(200);
        expect(await balanceOf(uf11)).toBe(before - amount);
        payments.get(paymentId)!.status = status;
        await notify(paymentId).expect(200);
        await notify(paymentId).expect(200);
        expect(await balanceOf(uf11)).toBe(before);
        const entries = (await get('adminA', `fees/lots/${uf11}`).expect(200)).body.entries as Record<string, unknown>[];
        const reversal = entries.find((e) => e.kind === 'reversal' && e.reason === reason);
        expect(reversal).toMatchObject({ amount, concept: 'Anulación: Pago en línea' });
        const audits = (await auditOf(barrioA, 'fee.reverse')).filter((a) => a.detail.reason === reason);
        expect(audits).toHaveLength(1);
        expect(audits[0].detail).toMatchObject({ lotId: uf11, amount: -amount, paymentId });
      }
    });

    test('una devolución parcial vuelve a sumar a la deuda solo lo devuelto, y no se repite con cada aviso', async () => {
      await owe(uf11, 5000);
      const before = await balanceOf(uf11);
      const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
      const paymentId = mpPayment(intentId, amount);
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf11)).toBe(before - amount);
      // Mercado Pago devuelve 1.000: el pago sigue aprobado, con lo devuelto aparte.
      payments.get(paymentId)!.transaction_amount_refunded = 1000;
      await notify(paymentId).expect(200);
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf11)).toBe(before - amount + 1000);
      // Otra devolución, por 500 más: suma solo esos 500.
      payments.get(paymentId)!.transaction_amount_refunded = 1500;
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf11)).toBe(before - amount + 1500);
      const entries = (await get('adminA', `fees/lots/${uf11}`).expect(200)).body.entries as Record<string, unknown>[];
      const refunds = entries.filter((e) => e.kind === 'refund');
      expect(refunds.map((e) => e.amount).sort()).toEqual([1000, 500].sort());
      expect(refunds[0]).toMatchObject({ concept: `Devolución de Mercado Pago del pago ${paymentId}` });
      // Al final lo devuelve entero: suma lo que faltaba, sin anular dos veces.
      payments.get(paymentId)!.status = 'refunded';
      payments.get(paymentId)!.transaction_amount_refunded = amount;
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf11)).toBe(before);
      const audits = (await auditOf(barrioA, 'fee.online_refund')).filter((a) => a.detail.paymentId === paymentId);
      expect(audits.map((a) => a.detail.amount)).toEqual([1000, 500, amount - 1500]);
    });

    test('desde Expensas no se anula a mano una devolución ni un pago con devoluciones', async () => {
      await owe(uf11, 2000);
      const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
      const paymentId = mpPayment(intentId, amount);
      await notify(paymentId).expect(200);
      payments.get(paymentId)!.transaction_amount_refunded = 300;
      await notify(paymentId).expect(200);
      const entries = (await get('adminA', `fees/lots/${uf11}`).expect(200)).body.entries as Record<string, unknown>[];
      const refund = entries.find((e) => e.kind === 'refund' && e.concept === `Devolución de Mercado Pago del pago ${paymentId}`)!;
      const payment = entries.find((e) => e.kind === 'payment' && e.reference === `Mercado Pago ${paymentId}`)!;
      const r1 = await post('adminA', `fees/entries/${refund.id}/reverse`, { reason: 'Error' });
      expect(r1.status).toBe(409);
      expect(r1.body.message).toBe('Una devolución de Mercado Pago no se anula a mano.');
      const r2 = await post('adminA', `fees/entries/${payment.id}/reverse`, { reason: 'Error' });
      expect(r2.status).toBe(409);
      expect(r2.body.message).toBe('Ese pago tiene devoluciones de Mercado Pago: no se anula a mano.');
    });

    test('un aviso de devolución de un pago que nunca entró no anota nada', async () => {
      const before = await balanceOf(uf11);
      const { intentId, amount } = (await checkout('owner11', uf11).expect(201)).body;
      const paymentId = mpPayment(intentId, amount, 'refunded');
      await notify(paymentId).expect(200);
      expect(await balanceOf(uf11)).toBe(before);
    });

    test('solo paga un residente de la UF, y solo si hay saldo', async () => {
      await checkout('owner11', uf10).expect(404);
      await checkout('adminA', uf10).expect(403);
      expect(await balanceOf(uf10)).toBe(0);
      const none = await checkout('ownerA', uf10);
      expect(none.status).toBe(409);
      expect(none.body.message).toBe('Tu UF no tiene saldo para pagar.');
    });
  });

  describe('cobro simulado', () => {
    test('con el cobro simulado el vecino aprueba el pago en el panel y entra una sola vez', async () => {
      await owe(ufS, 4321, barrioS);
      const res = await checkout('ownerS', ufS, barrioS);
      expect(res.status).toBe(201);
      expect(res.body.checkoutUrl).toBe(`/b/${barrioS}/expensas/pago-simulado/${res.body.intentId}`);
      const intent = await get('ownerS', `fees/checkout/${res.body.intentId}`, barrioS).expect(200);
      expect(intent.body).toMatchObject({ amount: 4321, paid: false, provider: 'simulator' });
      await post('ownerS', `fees/checkout/${res.body.intentId}/simulate`, {}, barrioS).expect(201);
      expect(await balanceOf(ufS, barrioS)).toBe(0);
      const entry = (await get('adminA', `fees/lots/${ufS}`, barrioS).expect(200)).body.entries[0];
      expect(entry).toMatchObject({ method: 'mercadopago', reference: 'Pago simulado' });
      const again = await post('ownerS', `fees/checkout/${res.body.intentId}/simulate`, {}, barrioS);
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese pago ya entró.');
    });

    test('el vecino puede pagar una parte del saldo: entra eso y le queda el resto', async () => {
      await owe(ufS, 10000, barrioS);
      const before = await balanceOf(ufS, barrioS);
      const res = await post('ownerS', 'fees/checkout', { lotId: ufS, returnTo: 'http://panel.local:3001', amount: 2500.5 }, barrioS);
      expect(res.status).toBe(201);
      expect(res.body.amount).toBe(2500.5);
      await post('ownerS', `fees/checkout/${res.body.intentId}/simulate`, {}, barrioS).expect(201);
      expect(await balanceOf(ufS, barrioS)).toBeCloseTo(before - 2500.5);
      expect((await auditOf(barrioS, 'fee.checkout')).at(-1)?.detail).toMatchObject({ amount: 2500.5, partial: true });
    });

    test('no se paga más que el saldo, ni cero, ni con más de dos decimales', async () => {
      const balance = await balanceOf(ufS, barrioS);
      const pay = (amount: unknown) =>
        post('ownerS', 'fees/checkout', { lotId: ufS, returnTo: 'http://panel.local:3001', amount }, barrioS);
      const tooMuch = await pay(balance + 1);
      expect(tooMuch.status).toBe(409);
      expect(tooMuch.body.message).toBe(
        `No podés pagar más que el saldo de tu UF ($ ${balance.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).`,
      );
      for (const bad of [0, -5, 10.555, 'mil']) expect((await pay(bad)).status).toBe(400);
      // Sin monto, paga el saldo completo, como siempre.
      const full = await post('ownerS', 'fees/checkout', { lotId: ufS, returnTo: 'http://panel.local:3001' }, barrioS);
      expect(full.body.amount).toBe(balance);
    });

    test('en un barrio que cobra con Mercado Pago el pago no se simula', async () => {
      await owe(uf11, 100);
      const { intentId } = (await checkout('owner11', uf11).expect(201)).body;
      const res = await post('owner11', `fees/checkout/${intentId}/simulate`);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Este barrio cobra con Mercado Pago: el pago no se simula.');
      await post('ownerA', `fees/checkout/${intentId}/simulate`).expect(404);
    });

    test('un pago simulado no se cobra después por Mercado Pago', async () => {
      await owe(ufS, 90, barrioS);
      const { intentId, amount } = (await checkout('ownerS', ufS, barrioS).expect(201)).body;
      await put(
        'adminA',
        'fees/online',
        { provider: 'mercadopago', accessToken: TOKEN, webhookSecret: SECRET },
        barrioS,
      ).expect(200);
      await notify(mpPayment(intentId, amount), { barrio: barrioS }).expect(200);
      expect(await balanceOf(ufS, barrioS)).toBe(amount);
      await put('adminA', 'fees/online', { provider: 'simulator' }, barrioS).expect(200);
      await post('ownerS', `fees/checkout/${intentId}/simulate`, {}, barrioS).expect(201);
    });

    test('la administración apaga el cobro en línea y el vecino ya no puede pagar', async () => {
      await owe(ufS, 50, barrioS);
      await put('adminA', 'fees/online', { provider: 'off' }, barrioS).expect(200);
      expect((await get('adminA', 'fees/online', barrioS).expect(200)).body).toMatchObject({ provider: null });
      const res = await checkout('ownerS', ufS, barrioS);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('El barrio todavía no cobra en línea.');
      expect((await get('ownerS', 'fees/online/available', barrioS).expect(200)).body).toEqual({ provider: null });
      expect((await auditOf(barrioS, 'fees.online_settings')).at(-1)?.detail).toEqual({ provider: 'off' });
    });
  });
});
