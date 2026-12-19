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
  unique,
} from './helpers';

/**
 * Consola de facturación de SurPass: lo que Sistemas Informáticos del Sur le cobra a cada barrio.
 * Un abono mensual por UF activa (con alguien vigente en el padrón) según el plan del barrio, más
 * la puesta en marcha en la primera factura. La factura va al barrio o a su organización (la
 * administradora o la empresa de seguridad). Solo la plataforma ve y maneja esto.
 */
describe('facturación de la plataforma', () => {
  let app: INestApplication;
  let db: Database;
  let orgName: string;
  let barrioA: string;
  let barrioB: string;
  let barrioAName: string;
  let barrioBName: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const get = (who: string, path: string) => api().get(`/platform/billing/${path}`).set(as(who));
  const post = (who: string, path: string, body: Body = {}) =>
    api().post(`/platform/billing/${path}`).set(as(who)).send(body);
  const put = (who: string, path: string, body: Body = {}) =>
    api().put(`/platform/billing/${path}`).set(as(who)).send(body);
  const platformAudit = async (action: string) =>
    (
      await db.query<{ detail: Record<string, unknown>; entity_id: string }>(
        'select detail, entity_id from audit_log where community_id is null and action = $1 order by id',
        [action],
      )
    ).rows;
  type Invoice = {
    id: string;
    communityId: string;
    period: string;
    customerName: string;
    communityName: string;
    planName: string;
    units: number;
    unitPrice: number;
    setupFee: number;
    total: number;
    status: string;
  };
  const invoicesOf = async (period: string) =>
    ((await get('root', `invoices?period=${period}`).expect(200)).body as Invoice[]).filter((i) =>
      [barrioA, barrioB].includes(i.communityId),
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    orgName = unique('Seguridad del Sur');
    const org = await createOrganization(db, orgName);
    barrioAName = unique('Los Álamos');
    barrioBName = unique('El Ceibo');
    barrioA = await createCommunity(db, { name: barrioAName, organizationId: org });
    barrioB = await createCommunity(db, { name: barrioBName });
    // UF 1 y 2 del barrio A tienen gente en el padrón; la 3 está vacía y no se cobra.
    const lot = (barrio: string, code: string, occupied: boolean) =>
      db.withCommunity(barrio, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          'insert into lots (community_id, code) values ($1, $2) returning id',
          [barrio, code],
        );
        if (!occupied) return;
        const person = await tx.query<{ id: string }>(
          'insert into persons (community_id, full_name) values ($1, $2) returning id',
          [barrio, `Vecino ${code}`],
        );
        await tx.query("insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')", [
          barrio,
          rows[0].id,
          person.rows[0].id,
        ]);
      });
    await lot(barrioA, '1', true);
    await lot(barrioA, '2', true);
    await lot(barrioA, '3', false);
    await lot(barrioB, '1', true);
    Object.assign(users, {
      root: await createUser(db, { role: 'super_admin' }),
      support: await createUser(db, { role: 'platform_support' }),
      orgAdmin: await createUser(db, { role: 'org_admin', organizationId: org }),
      admin: await createUser(db, { role: 'community_admin', communityId: barrioA }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('solo la plataforma ve la facturación: ni soporte, ni la organización, ni el barrio', async () => {
    for (const who of ['support', 'orgAdmin', 'admin']) {
      await get(who, 'plans').expect(403);
      await get(who, 'subscriptions').expect(403);
      await get(who, 'invoices?period=2026-11').expect(403);
      await post(who, 'runs', { period: '2026-11' }).expect(403);
    }
    await api().get('/platform/billing/plans').expect(401);
  });

  describe('planes', () => {
    test('hay tres planes, sin precio hasta que la plataforma lo fija', async () => {
      const res = await get('root', 'plans').expect(200);
      expect(res.body).toEqual([
        expect.objectContaining({ code: 'accesos', name: 'Accesos' }),
        expect.objectContaining({ code: 'guardia', name: 'Accesos y guardia' }),
        expect.objectContaining({ code: 'completo', name: 'Completo' }),
      ]);
    });

    test('la plataforma fija el precio por UF y la puesta en marcha de cada plan', async () => {
      const res = await put('root', 'plans/completo', { pricePerUnit: 3500, setupFee: 250000 }).expect(200);
      expect(res.body).toMatchObject({ code: 'completo', pricePerUnit: 3500, setupFee: 250000 });
      await put('root', 'plans/accesos', { pricePerUnit: 1200, setupFee: 100000 }).expect(200);
      expect((await platformAudit('billing.plan_price')).at(-1)?.detail).toEqual({
        plan: 'accesos',
        pricePerUnit: 1200,
        setupFee: 100000,
      });
    });

    test.each([
      [{ pricePerUnit: -1, setupFee: 0 }],
      [{ pricePerUnit: 100 }],
      [{ pricePerUnit: 100, setupFee: 0, extra: true }],
    ])('rechaza un precio inválido: %j', async (body) => {
      await put('root', 'plans/completo', body).expect(400);
    });

    test('un plan que no existe', async () => {
      await put('root', 'plans/oro', { pricePerUnit: 1, setupFee: 0 }).expect(404);
    });
  });

  describe('abonos', () => {
    test('cada barrio figura con sus UF activas, sin abono al principio', async () => {
      const res = await get('root', 'subscriptions').expect(200);
      const a = res.body.find((s: { communityId: string }) => s.communityId === barrioA);
      expect(a).toEqual({
        communityId: barrioA,
        communityName: barrioAName,
        organizationName: orgName,
        activeUnits: 2,
        plan: null,
        billTo: null,
        startsOn: null,
        endsOn: null,
      });
    });

    test('la plataforma le da un plan al barrio y elige a quién se le factura', async () => {
      const res = await put('root', `subscriptions/${barrioA}`, {
        plan: 'completo',
        billTo: 'organization',
        startsOn: '2026-11-01',
      }).expect(200);
      expect(res.body).toMatchObject({
        plan: 'completo',
        billTo: 'organization',
        startsOn: '2026-11-01',
        endsOn: null,
      });
      await put('root', `subscriptions/${barrioB}`, {
        plan: 'accesos',
        billTo: 'community',
        startsOn: '2026-12-01',
      }).expect(200);
      expect((await platformAudit('billing.subscription')).at(-1)).toMatchObject({
        entity_id: barrioB,
        detail: { plan: 'accesos', billTo: 'community', startsOn: '2026-12-01' },
      });
    });

    test('a un barrio sin organización se le factura a él', async () => {
      const res = await put('root', `subscriptions/${barrioB}`, {
        plan: 'accesos',
        billTo: 'organization',
        startsOn: '2026-12-01',
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Ese barrio no tiene organización: facturale al barrio.');
    });

    test('un barrio que no existe', async () => {
      await put('root', 'subscriptions/00000000-0000-4000-8000-000000000000', {
        plan: 'accesos',
        billTo: 'community',
        startsOn: '2026-12-01',
      }).expect(404);
    });
  });

  describe('facturar el mes', () => {
    test('factura el mes a los barrios con abono, por sus UF activas y con la puesta en marcha', async () => {
      const res = await post('root', 'runs', { period: '2026-11' }).expect(201);
      expect(res.body.created).toBeGreaterThanOrEqual(1);
      const [a, ...rest] = await invoicesOf('2026-11');
      expect(rest).toEqual([]);
      expect(a).toMatchObject({
        communityId: barrioA,
        period: '2026-11',
        customerName: orgName,
        communityName: barrioAName,
        planName: 'Completo',
        units: 2,
        unitPrice: 3500,
        setupFee: 250000,
        total: 257000,
        status: 'pending',
      });
      expect((await platformAudit('billing.run')).at(-1)?.detail).toMatchObject({ period: '2026-11' });
    });

    test('facturar de nuevo el mismo mes no repite facturas', async () => {
      await post('root', 'runs', { period: '2026-11' }).expect(201);
      expect(await invoicesOf('2026-11')).toHaveLength(1);
    });

    test('la puesta en marcha se cobra una sola vez y el barrio nuevo entra desde su mes', async () => {
      await post('root', 'runs', { period: '2026-12' }).expect(201);
      const list = await invoicesOf('2026-12');
      expect(list.find((i) => i.communityId === barrioA)).toMatchObject({ setupFee: 0, total: 7000 });
      expect(list.find((i) => i.communityId === barrioB)).toMatchObject({
        customerName: barrioBName,
        units: 1,
        unitPrice: 1200,
        setupFee: 100000,
        total: 101200,
      });
    });

    test('cambiar el precio no cambia lo ya facturado', async () => {
      await put('root', 'plans/completo', { pricePerUnit: 4000, setupFee: 250000 }).expect(200);
      expect((await invoicesOf('2026-11'))[0]).toMatchObject({ unitPrice: 3500, total: 257000 });
    });

    test('un mes que todavía no se puede facturar, o mal escrito', async () => {
      const res = await post('root', 'runs', { period: '2099-01' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ese mes todavía no se puede facturar.');
      await post('root', 'runs', { period: '2026-13' }).expect(400);
    });
  });

  describe('cobrar y anular', () => {
    test('la plataforma registra el pago de una factura, una sola vez', async () => {
      const a = (await invoicesOf('2026-11'))[0];
      const res = await post('root', `invoices/${a.id}/payment`, {
        paidOn: '2026-11-08',
        reference: 'Transferencia 77',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'paid', paidOn: '2026-11-08', paymentReference: 'Transferencia 77' });
      const again = await post('root', `invoices/${a.id}/payment`, { paidOn: '2026-11-09' });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa factura ya está pagada.');
      const voided = await post('root', `invoices/${a.id}/void`, { reason: 'Error' });
      expect(voided.status).toBe(409);
      expect(voided.body.message).toBe('Una factura pagada no se anula.');
      expect((await platformAudit('billing.payment')).at(-1)?.detail).toMatchObject({ invoiceId: a.id });
    });

    test('una factura mal hecha se anula con motivo y el mes se vuelve a facturar', async () => {
      const b = (await invoicesOf('2026-12')).find((i) => i.communityId === barrioB)!;
      await post('root', `invoices/${b.id}/void`, {}).expect(400);
      const res = await post('root', `invoices/${b.id}/void`, { reason: 'El barrio empezó en enero' }).expect(201);
      expect(res.body).toMatchObject({ status: 'void', voidReason: 'El barrio empezó en enero' });
      const again = await post('root', `invoices/${b.id}/void`, { reason: 'Otra vez' });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa factura ya está anulada.');
      const pay = await post('root', `invoices/${b.id}/payment`, { paidOn: '2026-12-02' });
      expect(pay.status).toBe(409);
      expect(pay.body.message).toBe('Esa factura está anulada.');

      // Facturado de nuevo, el barrio vuelve a llevar la puesta en marcha: la anulada no cuenta.
      await post('root', 'runs', { period: '2026-12' }).expect(201);
      const list = (await invoicesOf('2026-12')).filter((i) => i.communityId === barrioB);
      expect(list.map((i) => i.status).sort()).toEqual(['pending', 'void']);
      expect(list.find((i) => i.status === 'pending')).toMatchObject({ setupFee: 100000 });
    });

    test('un pago no puede tener fecha futura', async () => {
      const a = (await invoicesOf('2026-12')).find((i) => i.communityId === barrioA)!;
      const res = await post('root', `invoices/${a.id}/payment`, { paidOn: '2099-01-01' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('La fecha del pago no puede ser futura.');
    });
  });

  describe('fin del abono', () => {
    test('un barrio que deja SurPass no se factura después del fin del abono', async () => {
      const res = await put('root', `subscriptions/${barrioB}`, { plan: null, endsOn: '2026-12-31' }).expect(200);
      expect(res.body).toMatchObject({ plan: 'accesos', endsOn: '2026-12-31' });
      await post('root', 'runs', { period: '2027-01' }).expect(201);
      const list = await invoicesOf('2027-01');
      expect(list.map((i) => i.communityId)).toEqual([barrioA]);
    });

    test('el fin no puede ser antes del comienzo', async () => {
      const res = await put('root', `subscriptions/${barrioB}`, { plan: null, endsOn: '2026-11-30' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('El abono no puede terminar antes de empezar.');
    });
  });

  test('la planilla del mes se descarga y queda en la auditoría', async () => {
    const res = await api().get('/platform/billing/invoices/sheet?period=2026-12').set(as('root')).buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['cache-control']).toBe('private, no-store');
    const lines = res.text.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe('Cliente;Barrio;Plan;UF;Precio por UF;Puesta en marcha;Total;Estado');
    expect(lines.find((l) => l.startsWith(`${barrioBName};`) && l.endsWith(';Anulada'))).toBeDefined();
    expect((await platformAudit('billing.download')).at(-1)?.detail).toMatchObject({ period: '2026-12' });
  });
});
