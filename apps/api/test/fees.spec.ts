import { addDays, localToday } from '../src/authorizations/validity';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Expensas: la administración liquida el mes con el monto de cada UF, registra los pagos y anula
 * con motivo lo cargado por error. La cuenta de cada UF es de solo agregado: el saldo es la suma
 * de lo que debe menos lo que pagó. Una multa resuelta pasa sola a la cuenta de su UF. Los
 * residentes ven la cuenta de su UF.
 */
describe('expensas', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let uf12: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  type Body = Record<string, unknown>;
  type Entry = { id: string; kind: string; amount: number; concept: string; reversedBy: string | null };
  type Account = { lotId: string; code: string; balance: number; entries: Entry[] };
  const post = (who: string, path: string, body: Body = {}, barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/${path}`)
      .set(as(who))
      .send(body);
  const get = (who: string, path: string, barrio = barrioA) =>
    api()
      .get(`${base(barrio)}/${path}`)
      .set(as(who));
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const account = async (lotId: string, who = 'adminA') =>
    (await get(who, `fees/lots/${lotId}`).expect(200)).body as Account;
  const balances = async () =>
    Object.fromEntries(
      ((await get('adminA', 'fees/lots').expect(200)).body as { code: string; balance: number }[]).map((l) => [
        l.code,
        l.balance,
      ]),
    );
  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;
  const resident = async (userId: string, fullName: string, lotId: string, kind: string) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrioA, fullName, userId],
    );
    await sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      lotId,
      person.id,
      kind,
    ]);
  };
  let month = 0;
  /** Un período nuevo para cada prueba, así no chocan entre sí. */
  const nextPeriod = () => {
    month += 1;
    return `2030-${String(month).padStart(2, '0')}`;
  };
  const issue = async (items: { lotId: string; amount: number }[], body: Body = {}) => {
    const period = nextPeriod();
    const res = await post('adminA', 'fees/periods', { period, dueDate: `${period}-10`, items, ...body });
    expect(res.status).toBe(201);
    return { period, body: res.body };
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de las Cuentas' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    uf12 = await newLot('12');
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
    await resident(users.ownerA.id, 'Olga Titular', uf10, 'owner');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('liquidar el mes', () => {
    test('carga el monto de cada UF, suma a su cuenta y queda auditado', async () => {
      const before = await balances();
      const { period, body } = await issue([
        { lotId: uf10, amount: 85000.5 },
        { lotId: uf11, amount: 92000 },
      ]);
      expect(body).toMatchObject({ period, dueDate: `${period}-10`, units: 2, total: 177000.5 });
      const after = await balances();
      expect(after['10'] - before['10']).toBeCloseTo(85000.5);
      expect(after['11'] - before['11']).toBe(92000);
      expect(after['12']).toBe(before['12']);
      const entry = (await account(uf10)).entries.find(
        (e) => e.kind === 'fee' && e.concept === `Expensas ${period.slice(5)}/${period.slice(0, 4)}`,
      );
      expect(entry).toMatchObject({ amount: 85000.5, concept: `Expensas ${period.slice(5)}/${period.slice(0, 4)}` });
      const audit = (await auditOf('fee.issue')).find((a) => a.detail.period === period);
      expect(audit).toMatchObject({ actor_user_id: users.adminA.id, detail: { units: 2, total: 177000.5 } });
    });

    test('un mes se liquida una sola vez', async () => {
      const { period } = await issue([{ lotId: uf10, amount: 1000 }]);
      const again = await post('adminA', 'fees/periods', {
        period,
        dueDate: `${period}-10`,
        items: [{ lotId: uf11, amount: 1000 }],
      });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese mes ya está liquidado.');
    });

    test.each([
      [{ items: [] }, 'Cargá el monto de al menos una UF.'],
      [{ items: [{ lotId: 'UF10', amount: 0 }] }, null],
      [{ period: '2030-13' }, 'Ese mes no es válido.'],
      [{ dueDate: '10/01/2030' }, null],
    ])('rechaza una liquidación mal armada: %j', async (change, message) => {
      const period = nextPeriod();
      const res = await post('adminA', 'fees/periods', {
        period,
        dueDate: `${period}-10`,
        items: [{ lotId: uf10, amount: 100 }],
        ...change,
      });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('no repite una UF, no acepta montos en cero y la UF tiene que ser del barrio', async () => {
      const period = nextPeriod();
      const body = (items: unknown[]) => ({ period, dueDate: `${period}-10`, items });
      const twice = await post(
        'adminA',
        'fees/periods',
        body([
          { lotId: uf10, amount: 1 },
          { lotId: uf10, amount: 2 },
        ]),
      );
      expect(twice.status).toBe(400);
      expect(JSON.stringify(twice.body)).toContain('Una UF figura dos veces.');
      await post('adminA', 'fees/periods', body([{ lotId: uf10, amount: 0 }])).expect(400);
      const foreign = await newLot('99', barrioB);
      const other = await post('adminA', 'fees/periods', body([{ lotId: foreign, amount: 1 }]));
      expect(other.status).toBe(404);
      expect(other.body.message).toBe('Esa UF no existe en este barrio.');
    });

    test('la lista de meses dice cuántas UF y cuánto se liquidó', async () => {
      const { period } = await issue([
        { lotId: uf10, amount: 10 },
        { lotId: uf11, amount: 20 },
        { lotId: uf12, amount: 30 },
      ]);
      const list = (await get('adminA', 'fees/periods').expect(200)).body as Body[];
      expect(list.find((p) => p.period === period)).toMatchObject({
        units: 3,
        total: 60,
        issuedByName: 'Usuario de Prueba',
      });
    });

    test('liquida también el personal; el jefe, la guardia y los vecinos no', async () => {
      const period = nextPeriod();
      const body = { period, dueDate: `${period}-10`, items: [{ lotId: uf12, amount: 5 }] };
      await post('staffA', 'fees/periods', body).expect(201);
      for (const who of ['chiefA', 'guardA', 'ownerA']) await post(who, 'fees/periods', body).expect(403);
    });
  });

  describe('pagos y anulaciones', () => {
    test('un pago baja el saldo de la UF y queda auditado con su medio', async () => {
      await issue([{ lotId: uf12, amount: 50000 }]);
      const before = (await balances())['12'];
      const res = await post('adminA', 'fees/payments', {
        lotId: uf12,
        amount: 30000,
        method: 'transfer',
        reference: 'Transferencia 0001234',
        paidOn: '2026-01-08',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        kind: 'payment',
        amount: -30000,
        method: 'transfer',
        reference: 'Transferencia 0001234',
      });
      expect((await balances())['12']).toBe(before - 30000);
      const audit = (await auditOf('fee.payment')).find((a) => a.detail.entryId === res.body.id);
      expect(audit).toMatchObject({ detail: { lotId: uf12, amount: 30000, method: 'transfer' } });
    });

    test.each([
      [{ amount: 0 }, null],
      [{ amount: -5 }, null],
      [{ method: 'bitcoin' }, null],
      [{ paidOn: '2999-01-01' }, 'La fecha del pago no puede ser futura.'],
    ])('rechaza un pago mal cargado: %j', async (change, message) => {
      const res = await post('adminA', 'fees/payments', {
        lotId: uf12,
        amount: 100,
        method: 'cash',
        paidOn: '2026-01-08',
        ...change,
      });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('anular devuelve el saldo, pide motivo y se hace una sola vez', async () => {
      const before = (await balances())['11'];
      const pay = (
        await post('adminA', 'fees/payments', {
          lotId: uf11,
          amount: 700,
          method: 'cash',
          paidOn: '2026-01-08',
        }).expect(201)
      ).body as Entry;
      expect((await balances())['11']).toBe(before - 700);
      const noReason = await post('adminA', `fees/entries/${pay.id}/reverse`, { reason: ' ' });
      expect(noReason.status).toBe(400);
      const res = await post('adminA', `fees/entries/${pay.id}/reverse`, { reason: 'Era de la UF 12' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ kind: 'reversal', amount: 700, reverses: pay.id });
      expect((await balances())['11']).toBe(before);
      const again = await post('adminA', `fees/entries/${pay.id}/reverse`, { reason: 'Otra vez' });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Ese movimiento ya está anulado.');
      const ofReversal = await post('adminA', `fees/entries/${res.body.id}/reverse`, { reason: 'Deshacer' });
      expect(ofReversal.status).toBe(409);
      expect(ofReversal.body.message).toBe('Una anulación no se anula: cargá el movimiento de nuevo.');
      const listed = (await account(uf11)).entries.find((e) => e.id === pay.id);
      expect(listed?.reversedBy).toBe(res.body.id);
      expect((await auditOf('fee.reverse')).find((a) => a.detail.entryId === pay.id)).toMatchObject({
        detail: { reason: 'Era de la UF 12' },
      });
    });

    test('la cuenta no se modifica ni se borra', async () => {
      const { id } = (
        await post('adminA', 'fees/payments', { lotId: uf10, amount: 1, method: 'cash', paidOn: '2026-01-08' }).expect(
          201,
        )
      ).body as Entry;
      await expect(sql(barrioA, 'update ledger_entries set amount = 0 where id = $1', [id])).rejects.toThrow();
      await expect(sql(barrioA, 'delete from ledger_entries where id = $1', [id])).rejects.toThrow();
    });
  });

  describe('multas', () => {
    const fine = async (outcome: string, fineAmount: number | null) => {
      const report = await post('adminA', 'infractions', {
        lotId: uf11,
        category: 'noise',
        occurredAt: new Date(Date.now() - 3_600_000).toISOString(),
        description: 'Música fuerte',
      }).expect(201);
      await post('adminA', `infractions/${report.body.id}/decision`, {
        outcome,
        fineAmount,
        reason: 'Reincide',
      }).expect(201);
      return report.body.id as string;
    };

    test('una multa resuelta pasa sola a la cuenta de la UF', async () => {
      const before = (await balances())['11'];
      const infractionId = await fine('fined', 25000);
      expect((await balances())['11']).toBe(before + 25000);
      const entry = (await account(uf11)).entries.find((e) => e.kind === 'fine' && e.amount === 25000);
      expect(entry?.concept).toMatch(/^Multa: ruidos molestos, acta del \d\d\/\d\d\/\d{4}$/);
      expect((await auditOf('fee.fine')).find((a) => a.detail.infractionId === infractionId)).toBeTruthy();
    });

    test('un apercibimiento o un acta anulada no cargan nada', async () => {
      const before = (await balances())['11'];
      await fine('warning', null);
      await fine('dismissed', null);
      expect((await balances())['11']).toBe(before);
    });
  });

  describe('qué ve cada uno', () => {
    test('el vecino ve la cuenta de su UF con el saldo, y no la de otra', async () => {
      const { period } = await issue([
        { lotId: uf10, amount: 1234 },
        { lotId: uf11, amount: 999 },
      ]);
      const mine = (await get('ownerA', 'fees/mine').expect(200)).body as Account[];
      expect(mine.map((a) => a.code)).toEqual(['10']);
      expect(mine[0].balance).toBe((await balances())['10']);
      expect(mine[0].entries[0]).toMatchObject({
        kind: 'fee',
        amount: 1234,
        concept: expect.stringContaining(period.slice(0, 4)),
      });
      expect((await account(uf10, 'ownerA')).code).toBe('10');
      await get('ownerA', `fees/lots/${uf11}`).expect(404);
    });

    test('la guardia y el jefe no ven expensas; otro barrio tampoco', async () => {
      for (const who of ['guardA', 'chiefA']) {
        await get(who, 'fees/lots').expect(403);
        await get(who, 'fees/mine').expect(403);
      }
      await get('adminB', `fees/lots/${uf10}`, barrioB).expect(404);
      expect((await get('adminB', 'fees/lots', barrioB).expect(200)).body).toEqual([
        expect.objectContaining({ code: '99', balance: 0 }),
      ]);
    });

    test('la planilla de saldos baja con una fila por UF y queda auditada', async () => {
      const res = await get('adminA', 'fees/sheet').expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['cache-control']).toBe('private, no-store');
      const lines = res.text
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(lines[0]).toBe('UF;Saldo;Último pago');
      expect(lines.slice(1).map((l) => l.split(';')[0])).toEqual(['10', '11', '12']);
      expect((await auditOf('fees.download')).length).toBeGreaterThan(0);
      await get('ownerA', 'fees/sheet').expect(403);
    });
  });

  describe('coeficientes y mora', () => {
    // Un barrio aparte: el reparto mira todas las UF con coeficiente del barrio.
    let barrioC: string;
    const ufs: Record<string, string> = {};
    const postC = (who: string, path: string, body: Body = {}) => post(who, path, body, barrioC);
    const lotsC = async () =>
      (await get('adminC', 'fees/lots', barrioC).expect(200)).body as {
        lotId: string;
        code: string;
        balance: number;
        share: number | null;
      }[];
    const accountC = async (lotId: string) =>
      (await get('adminC', `fees/lots/${lotId}`, barrioC).expect(200)).body as Account;
    const auditC = (action: string) =>
      sql<{ detail: Record<string, unknown> }>(
        barrioC,
        'select detail from audit_log where community_id = $1 and action = $2 order by id',
        [barrioC, action],
      );

    beforeAll(async () => {
      barrioC = await createCommunity(db, { name: 'Barrio de los Coeficientes' });
      for (const code of ['1', '2', '3', '4']) ufs[code] = await newLot(code, barrioC);
      users.adminC = await createUser(db, { role: 'community_admin', communityId: barrioC });
      users.staffC = await createUser(db, { role: 'community_staff', communityId: barrioC });
      users.ownerC = await createUser(db, { role: 'owner', communityId: barrioC });
      for (const who of ['adminC', 'staffC', 'ownerC']) tokens[who] = await login(app, users[who]);
    });

    test('sin coeficientes cargados no se puede repartir un total', async () => {
      const res = await postC('adminC', 'fees/periods', { period: '2031-01', dueDate: '2031-01-10', total: 1000 });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Cargá el coeficiente de las UF antes de repartir un total.');
    });

    test('la administración carga el coeficiente de cada UF y queda auditado', async () => {
      const res = await postC('staffC', 'fees/shares', {
        shares: [
          { lotId: ufs['1'], share: 33.333333 },
          { lotId: ufs['2'], share: 33.333333 },
          { lotId: ufs['3'], share: 33.333334 },
          { lotId: ufs['4'], share: null },
        ],
      });
      expect(res.status).toBe(201);
      const listed = Object.fromEntries((await lotsC()).map((l) => [l.code, l.share]));
      expect(listed).toEqual({ '1': 33.333333, '2': 33.333333, '3': 33.333334, '4': null });
      expect((await auditC('fee.shares')).at(-1)?.detail).toMatchObject({ units: 4 });
    });

    test.each([
      [{ shares: [{ lotId: 'x', share: 1 }] }],
      [{ shares: [{ share: -1 }] }],
      [{ shares: [{ share: 101 }] }],
    ])('rechaza coeficientes inválidos: %j', async (body) => {
      const shares = (body.shares as Body[]).map((s) => ({ lotId: ufs['1'], ...s }));
      expect((await postC('adminC', 'fees/shares', { shares })).status).toBe(400);
    });

    test('el vecino no carga coeficientes', async () => {
      await postC('ownerC', 'fees/shares', { shares: [{ lotId: ufs['1'], share: 1 }] }).expect(403);
    });

    test('liquidar un total lo reparte según el coeficiente; el redondeo va a la UF de mayor coeficiente', async () => {
      const res = await postC('adminC', 'fees/periods', { period: '2031-02', dueDate: '2026-02-10', total: 100 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ units: 3, total: 100 });
      const balance = Object.fromEntries((await lotsC()).map((l) => [l.code, l.balance]));
      expect(balance).toEqual({ '1': 33.33, '2': 33.33, '3': 33.34, '4': 0 });
    });

    test('se manda el monto de cada UF o el total a repartir, no los dos ni ninguno', async () => {
      const both = await postC('adminC', 'fees/periods', {
        period: '2031-03',
        dueDate: '2031-03-10',
        total: 100,
        items: [{ lotId: ufs['1'], amount: 1 }],
      });
      expect(both.status).toBe(400);
      expect(JSON.stringify(both.body)).toContain('Cargá el monto de cada UF o el total a repartir, no los dos.');
      expect((await postC('adminC', 'fees/periods', { period: '2031-03', dueDate: '2031-03-10' })).status).toBe(400);
    });

    test('con interés por mora, cada UF con deuda vencida suma el interés sobre lo vencido, una vez', async () => {
      // La UF 1 debe 33,33 del 2031-02, que venció el 10/02/2026. Paga 13,33: quedan 20 vencidos.
      await postC('adminC', 'fees/payments', {
        lotId: ufs['1'],
        amount: 13.33,
        method: 'cash',
        paidOn: '2026-01-05',
      }).expect(201);
      // La UF 2 paga todo: no debe nada vencido.
      await postC('adminC', 'fees/payments', {
        lotId: ufs['2'],
        amount: 33.33,
        method: 'cash',
        paidOn: '2026-01-05',
      }).expect(201);
      const res = await postC('adminC', 'fees/periods', {
        period: '2031-04',
        dueDate: '2099-04-10',
        total: 300,
        lateInterestPercent: 5,
      });
      expect(res.status).toBe(201);
      // El mes muestra solo las expensas; el interés va aparte.
      expect(res.body).toMatchObject({ units: 3, total: 300, interest: 2.67 });
      const interest1 = (await accountC(ufs['1'])).entries.filter((e) => e.kind === 'interest');
      expect(interest1).toEqual([
        expect.objectContaining({ amount: 1, concept: 'Interés por mora 04/2031: 5 % sobre $ 20,00 vencidos' }),
      ]);
      expect((await accountC(ufs['2'])).entries.filter((e) => e.kind === 'interest')).toEqual([]);
      expect((await accountC(ufs['3'])).entries.filter((e) => e.kind === 'interest')).toEqual([
        expect.objectContaining({ amount: 1.67 }),
      ]);
      expect((await auditC('fee.issue')).at(-1)?.detail).toMatchObject({ period: '2031-04', interest: 2.67 });
    });

    test('lo que todavía no venció no genera interés', async () => {
      // El 2031-04 vence en 2099: al liquidar el siguiente no está vencido.
      await postC('adminC', 'fees/payments', {
        lotId: ufs['1'],
        amount: 21,
        method: 'cash',
        paidOn: '2026-01-05',
      }).expect(201);
      await postC('adminC', 'fees/payments', {
        lotId: ufs['3'],
        amount: 35.01,
        method: 'cash',
        paidOn: '2026-01-05',
      }).expect(201);
      await postC('adminC', 'fees/periods', {
        period: '2031-05',
        dueDate: '2099-05-10',
        total: 300,
        lateInterestPercent: 5,
      }).expect(201);
      for (const code of ['1', '2', '3']) {
        const interest = (await accountC(ufs[code])).entries.filter(
          (e) => e.kind === 'interest' && e.concept.includes('05/2031'),
        );
        expect(interest).toEqual([]);
      }
    });

    test('con interés diario, cada peso vencido suma el porcentaje por cada día de atraso, sin cobrar dos veces los mismos días', async () => {
      const uf9 = await newLot('9', barrioC);
      // 1.000 que vencieron hace 10 días; paga 400 y quedan 600 vencidos.
      await postC('adminC', 'fees/periods', {
        period: '2032-01',
        dueDate: addDays(localToday(), -10),
        items: [{ lotId: uf9, amount: 1000 }],
      }).expect(201);
      await postC('adminC', 'fees/payments', { lotId: uf9, amount: 400, method: 'cash', paidOn: localToday() }).expect(201);
      const res = await postC('adminC', 'fees/periods', {
        period: '2032-02',
        dueDate: '2099-02-10',
        items: [{ lotId: uf9, amount: 100 }],
        lateInterestPercent: 0.1,
        lateInterestMode: 'daily',
      });
      expect(res.status).toBe(201);
      const interest = (await accountC(uf9)).entries.filter((e) => e.kind === 'interest');
      // 600 × 0,1 % × 10 días.
      expect(interest).toEqual([
        expect.objectContaining({
          amount: 6,
          concept: 'Interés por mora 02/2032: 0,1 % por día de atraso sobre $ 600,00 vencidos',
        }),
      ]);
      expect((await auditC('fee.issue')).at(-1)?.detail).toMatchObject({ lateInterestMode: 'daily', lateInterestPercent: 0.1 });

      // Liquidar de nuevo el mismo día no vuelve a cobrar esos 10 días.
      await postC('adminC', 'fees/periods', {
        period: '2032-03',
        dueDate: '2099-03-10',
        items: [{ lotId: uf9, amount: 100 }],
        lateInterestPercent: 0.1,
        lateInterestMode: 'daily',
      }).expect(201);
      expect((await accountC(uf9)).entries.filter((e) => e.kind === 'interest')).toHaveLength(1);
    });

    test('el interés diario puede ser hasta 1 % por día', async () => {
      const res = await postC('adminC', 'fees/periods', {
        period: '2032-04',
        dueDate: '2099-04-10',
        total: 1,
        lateInterestPercent: 2,
        lateInterestMode: 'daily',
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Por día, el interés puede ser hasta 1 %.');
      const unknown = await postC('adminC', 'fees/periods', {
        period: '2032-04',
        dueDate: '2099-04-10',
        total: 1,
        lateInterestPercent: 1,
        lateInterestMode: 'weekly',
      });
      expect(unknown.status).toBe(400);
    });

    test.each([[-1], [21], ['3']])('rechaza un interés de %j', async (lateInterestPercent) => {
      const res = await postC('adminC', 'fees/periods', {
        period: '2031-06',
        dueDate: '2031-06-10',
        total: 1,
        lateInterestPercent,
      });
      expect(res.status).toBe(400);
    });
  });
});
