import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Pago informado: el residente vigente informa desde el portal un pago por transferencia o
 * depósito, con el comprobante. No entra solo a la cuenta: la administración lo acepta (y recién
 * ahí se anota el pago) o lo rechaza con motivo, una sola vez.
 */
describe('pago informado con comprobante', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  const pdf = `data:application/pdf;base64,${PDF.toString('base64')}`;
  const jpeg = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}/fees`;
  const sql = <R extends Record<string, unknown> = { id: string }>(barrio: string, text: string, params: unknown[] = []) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const binary = (res: request.Test) =>
    res.buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown> }>(barrioA, 'select detail from audit_log where action = $1 order by id', [action]);
  const balanceOf = async (lotId: string) =>
    (await api().get(`${base()}/lots/${lotId}`).set(as('adminA')).expect(200)).body.balance as number;

  // El día del pago se cuenta en hora de Argentina, como en la API.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  const report = (who: string, body: Record<string, unknown>) =>
    api().post(`${base()}/payment-reports`).set(as(who)).send({
      lotId: uf10,
      amount: 85000,
      paidOn: today,
      method: 'transfer',
      file: pdf,
      ...body,
    });

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Comprobantes' });
    barrioB = await createCommunity(db);
    [{ id: uf10 }] = await sql(barrioA, `insert into lots (community_id, code) values ($1, '10') returning id`, [barrioA]);
    [{ id: uf11 }] = await sql(barrioA, `insert into lots (community_id, code) values ($1, '11') returning id`, [barrioA]);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    for (const [who, name, lot] of [
      ['ownerA', 'Olga Titular', uf10],
      ['owner11', 'Omar Once', uf11],
    ] as const) {
      const [person] = await sql(barrioA, 'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id', [
        barrioA,
        name,
        users[who].id,
      ]);
      await sql(barrioA, `insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner')`, [
        barrioA,
        lot,
        person.id,
      ]);
    }
    // La UF 10 debe un mes de expensas.
    await api()
      .post(`${base()}/periods`)
      .set(as('adminA'))
      .send({ period: '2030-01', dueDate: '2030-01-10', items: [{ lotId: uf10, amount: 85000 }] })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el vecino lo informa', () => {
    test('con el comprobante en PDF queda pendiente y no toca la cuenta todavía', async () => {
      const before = await balanceOf(uf10);
      const res = await report('ownerA', { reference: 'Transferencia 0001234', note: 'Pagué enero' }).expect(201);
      expect(res.body).toMatchObject({
        lotId: uf10,
        lotCode: '10',
        amount: 85000,
        paidOn: today,
        method: 'transfer',
        reference: 'Transferencia 0001234',
        note: 'Pagué enero',
        reportedByName: 'Olga Titular',
        contentType: 'application/pdf',
        state: 'pending',
        reason: null,
      });
      expect(await balanceOf(uf10)).toBe(before);
      const [audit] = (await auditOf('fee.payment_report')).slice(-1);
      expect(audit.detail).toEqual({ reportId: res.body.id, lotId: uf10, amount: 85000 });
    });

    test('también con una foto del comprobante', async () => {
      const res = await report('ownerA', { file: jpeg, amount: 1234.5, method: 'cash' }).expect(201);
      expect(res.body).toMatchObject({ contentType: 'image/jpeg', amount: 1234.5, method: 'cash' });
    });

    test('pide el comprobante, un monto mayor que cero y una fecha que no sea futura', async () => {
      const noFile = await report('ownerA', { file: undefined }).expect(400);
      expect(JSON.stringify(noFile.body)).toMatch(/Adjuntá el comprobante/);
      const fake = await report('ownerA', { file: `data:application/pdf;base64,${Buffer.from('hola').toString('base64')}` }).expect(400);
      expect(JSON.stringify(fake.body)).toMatch(/Subí un PDF o una foto/);
      const zero = await report('ownerA', { amount: 0 }).expect(400);
      expect(JSON.stringify(zero.body)).toMatch(/mayor que cero/);
      const future = await report('ownerA', { paidOn: '2099-01-01' }).expect(400);
      expect(future.body.message).toBe('La fecha del pago no puede ser futura.');
    });

    test('solo de una UF donde es residente vigente', async () => {
      const res = await report('ownerA', { lotId: uf11 }).expect(403);
      expect(res.body.message).toBe('Solo podés informar pagos de tu UF.');
    });

    test('la guardia y el jefe de seguridad no informan pagos', async () => {
      await report('guardA', {}).expect(403);
      await report('chiefA', {}).expect(403);
    });

    test('ve los suyos con su estado; el vecino de otra UF no los ve', async () => {
      const mine = (await api().get(`${base()}/payment-reports/mine`).set(as('ownerA')).expect(200)).body;
      expect(mine.length).toBeGreaterThanOrEqual(2);
      expect(mine.every((r: { lotCode: string }) => r.lotCode === '10')).toBe(true);
      const other = (await api().get(`${base()}/payment-reports/mine`).set(as('owner11')).expect(200)).body;
      expect(other).toEqual([]);
    });
  });

  describe('la administración lo revisa', () => {
    test('ve los pendientes con el comprobante', async () => {
      const created = (await report('ownerA', { reference: 'Para ver' }).expect(201)).body;
      const list = (await api().get(`${base()}/payment-reports`).query({ state: 'pending' }).set(as('staffA')).expect(200)).body;
      expect(list.find((r: { id: string }) => r.id === created.id)).toMatchObject({ state: 'pending', lotCode: '10' });
      const file = await binary(api().get(`${base()}/payment-reports/${created.id}/file`).set(as('adminA'))).expect(200);
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    });

    test('al aceptarlo se anota el pago en la cuenta de la UF, una sola vez', async () => {
      const created = (await report('ownerA', { amount: 85000, reference: 'Transf 999' }).expect(201)).body;
      const before = await balanceOf(uf10);
      const res = await api().post(`${base()}/payment-reports/${created.id}/accept`).set(as('adminA')).send({}).expect(201);
      expect(res.body).toMatchObject({ state: 'accepted', reviewedByName: expect.any(String) });
      expect(await balanceOf(uf10)).toBe(before - 85000);
      const [entry] = await sql<{ kind: string; amount: string; method: string; reference: string; paid_on: string }>(
        barrioA,
        `select e.kind, e.amount::text, e.method, e.reference, to_char(e.paid_on, 'YYYY-MM-DD') as paid_on
           from payment_report_reviews r join ledger_entries e on e.id = r.ledger_entry_id where r.report_id = $1`,
        [created.id],
      );
      expect(entry).toEqual({ kind: 'payment', amount: '-85000.00', method: 'transfer', reference: 'Transf 999', paid_on: today });
      const [audit] = (await auditOf('fee.payment_report_accept')).slice(-1);
      expect(audit.detail).toMatchObject({ reportId: created.id, lotId: uf10, amount: 85000, entryId: expect.any(String) });

      const again = await api().post(`${base()}/payment-reports/${created.id}/accept`).set(as('adminA')).send({}).expect(409);
      expect(again.body.message).toBe('Ese pago informado ya se revisó.');
      await api().post(`${base()}/payment-reports/${created.id}/reject`).set(as('adminA')).send({ reason: 'No' }).expect(409);
      expect(await balanceOf(uf10)).toBe(before - 85000);
    });

    test('lo rechaza con motivo, sin tocar la cuenta, y el vecino ve por qué', async () => {
      const created = (await report('ownerA', { amount: 5000 }).expect(201)).body;
      const before = await balanceOf(uf10);
      const noReason = await api().post(`${base()}/payment-reports/${created.id}/reject`).set(as('adminA')).send({}).expect(400);
      expect(JSON.stringify(noReason.body)).toMatch(/Escribí el motivo/);
      const res = await api()
        .post(`${base()}/payment-reports/${created.id}/reject`)
        .set(as('staffA'))
        .send({ reason: 'No llegó la transferencia' })
        .expect(201);
      expect(res.body).toMatchObject({ state: 'rejected', reason: 'No llegó la transferencia' });
      expect(await balanceOf(uf10)).toBe(before);
      const mine = (await api().get(`${base()}/payment-reports/mine`).set(as('ownerA'))).body;
      expect(mine.find((r: { id: string }) => r.id === created.id)).toMatchObject({
        state: 'rejected',
        reason: 'No llegó la transferencia',
      });
      const [audit] = (await auditOf('fee.payment_report_reject')).slice(-1);
      expect(audit.detail).toEqual({ reportId: created.id, lotId: uf10, amount: 5000 });
    });

    test('la lista se filtra por estado', async () => {
      const accepted = (await api().get(`${base()}/payment-reports`).query({ state: 'accepted' }).set(as('adminA'))).body;
      expect(accepted.length).toBeGreaterThan(0);
      expect(accepted.every((r: { state: string }) => r.state === 'accepted')).toBe(true);
      await api().get(`${base()}/payment-reports`).query({ state: 'otro' }).set(as('adminA')).expect(400);
    });
  });

  describe('quién ve qué', () => {
    test('el comprobante lo ven la administración y los residentes de la UF; nadie más', async () => {
      const created = (await report('ownerA', {}).expect(201)).body;
      await binary(api().get(`${base()}/payment-reports/${created.id}/file`).set(as('ownerA'))).expect(200);
      await binary(api().get(`${base()}/payment-reports/${created.id}/file`).set(as('owner11'))).expect(404);
      await binary(api().get(`${base()}/payment-reports/${created.id}/file`).set(as('guardA'))).expect(403);
    });

    test('la guardia, el jefe de seguridad y los vecinos no revisan', async () => {
      const created = (await report('ownerA', {}).expect(201)).body;
      for (const who of ['guardA', 'chiefA', 'ownerA']) {
        await api().get(`${base()}/payment-reports`).set(as(who)).expect(403);
        await api().post(`${base()}/payment-reports/${created.id}/accept`).set(as(who)).send({}).expect(403);
      }
    });

    test('otro barrio no ve ni revisa los de este', async () => {
      const created = (await report('ownerA', {}).expect(201)).body;
      expect((await api().get(`${base(barrioB)}/payment-reports`).set(as('adminB')).expect(200)).body).toEqual([]);
      await api().post(`${base(barrioB)}/payment-reports/${created.id}/accept`).set(as('adminB')).send({}).expect(404);
      await api().post(`${base()}/payment-reports/${created.id}/accept`).set(as('adminB')).expect(403);
    });
  });
});
