import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

describe('importación del padrón desde planilla', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const importInto = (barrio: string, who: string, csv: string, dryRun?: boolean) =>
    api().post(`/communities/${barrio}/registry/import`).set(as(who)).send({ csv, dryRun });
  const sheet = (...lines: string[]) => lines.join('\n');
  const HEADER = 'lote;manzana;nombre;documento;vinculo;telefono;email;desde;hasta;patente';

  let seq = 0;
  /** DNI y patente distintos en cada llamada, para que las pruebas no choquen entre sí. */
  const dni = () => String(50_000_000 + (Date.now() % 100_000) * 100 + (seq++ % 100));
  const plate = () => `IM${String(100 + (seq++ % 900))}${String.fromCharCode(65 + (seq % 26))}${String.fromCharCode(65 + ((seq * 7) % 26))}`;

  const lotsOf = async (barrio: string, who: string) =>
    (await api().get(`/communities/${barrio}/lots`).set(as(who)).expect(200)).body as {
      id: string;
      code: string;
      block: string | null;
      residentCount: number;
    }[];
  const lotDetail = async (barrio: string, who: string, code: string) => {
    const lot = (await lotsOf(barrio, who)).find((l) => l.code === code);
    if (!lot) throw new Error(`No se encontró el lote ${code}`);
    return (await api().get(`/communities/${barrio}/lots/${lot.id}`).set(as(who)).expect(200)).body;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    const users: Record<string, TestUser> = {
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      staffB: await createUser(db, { role: 'community_staff', communityId: barrioB }),
    };
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('crea lotes, personas, vínculos y vehículos de una planilla', async () => {
    const [lot1, lot2] = [unique('L'), unique('L')];
    const [doc1, doc2, doc3] = [dni(), dni(), dni()];
    const car = plate();
    const res = await importInto(
      barrioA,
      'staffA',
      sheet(
        HEADER,
        `${lot1};Manzana 1;Ana Pérez;${doc1};propietaria;1155550000;ana@example.com;;;${car}`,
        `${lot1};Manzana 1;Beto Pérez;${doc2};conviviente;;;;;`,
        `${lot2};Manzana 2;Carla Ruiz;${doc3};inquilina;;;01/03/2026;28/02/2027;`,
      ),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      dryRun: false,
      lots: { created: 2, existing: 0 },
      persons: { created: 3, existing: 0 },
      links: { created: 3, existing: 0 },
      vehicles: { created: 1, existing: 0 },
      warnings: [],
      ignoredColumns: [],
    });

    const first = await lotDetail(barrioA, 'staffA', lot1);
    expect(first.block).toBe('Manzana 1');
    expect(first.residents.map((r: { fullName: string; kind: string }) => [r.fullName, r.kind])).toEqual([
      ['Ana Pérez', 'owner'],
      ['Beto Pérez', 'cohabitant'],
    ]);
    expect(first.vehicles.map((v: { plate: string }) => v.plate)).toEqual([car]);

    const second = await lotDetail(barrioA, 'staffA', lot2);
    expect(second.residents).toEqual([
      expect.objectContaining({
        fullName: 'Carla Ruiz',
        documentNumber: doc3,
        kind: 'tenant',
        validFrom: '2026-03-01',
        validUntil: '2027-02-28',
      }),
    ]);
  });

  test('guarda teléfono y correo de la persona', async () => {
    const lot = unique('L');
    const doc = dni();
    await importInto(barrioA, 'staffA', sheet(HEADER, `${lot};;Dora Sosa;${doc};;1144443333;dora@example.com;;;`)).expect(200);
    const found = await api().get(`/communities/${barrioA}/persons`).query({ search: doc }).set(as('staffA'));
    expect(found.body).toEqual([
      expect.objectContaining({ fullName: 'Dora Sosa', phone: '1144443333', email: 'dora@example.com' }),
    ]);
  });

  test('en modo de prueba devuelve el resumen y no escribe nada', async () => {
    const lot = unique('L');
    const csv = sheet(HEADER, `${lot};;Elsa Díaz;${dni()};;;;;;${plate()}`);
    const preview = await importInto(barrioA, 'staffA', csv, true);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      dryRun: true,
      lots: { created: 1, existing: 0 },
      persons: { created: 1, existing: 0 },
      links: { created: 1, existing: 0 },
      vehicles: { created: 1, existing: 0 },
    });
    expect((await lotsOf(barrioA, 'staffA')).map((l) => l.code)).not.toContain(lot);
  });

  test('importar dos veces la misma planilla no duplica nada', async () => {
    const lot = unique('L');
    const csv = sheet(HEADER, `${lot};;Fede Paz;${dni()};;;;;;${plate()}`, `${lot};;Gabi Paz;${dni()};conviviente;;;;;`);
    await importInto(barrioA, 'staffA', csv).expect(200);
    const again = await importInto(barrioA, 'staffA', csv);
    expect(again.body).toMatchObject({
      lots: { created: 0, existing: 1 },
      persons: { created: 0, existing: 2 },
      links: { created: 0, existing: 2 },
      vehicles: { created: 0, existing: 1 },
    });
    const detail = await lotDetail(barrioA, 'staffA', lot);
    expect(detail.residents).toHaveLength(2);
    expect(detail.vehicles).toHaveLength(1);
  });

  test('una persona sin documento no se duplica al reimportar su lote', async () => {
    const lot = unique('L');
    const csv = sheet('lote;nombre', `${lot};Hugo Sin Documento`);
    await importInto(barrioA, 'staffA', csv).expect(200);
    const again = await importInto(barrioA, 'staffA', csv);
    expect(again.body).toMatchObject({ persons: { created: 0, existing: 1 }, links: { created: 0, existing: 1 } });
    expect((await lotDetail(barrioA, 'staffA', lot)).residents).toHaveLength(1);
  });

  test('una misma persona puede figurar en dos lotes y se crea una sola vez', async () => {
    const [lot1, lot2] = [unique('L'), unique('L')];
    const doc = dni();
    const res = await importInto(
      barrioA,
      'staffA',
      sheet('lote;nombre;documento', `${lot1};Inés Vera;${doc}`, `${lot2};Inés Vera;${doc}`),
    );
    expect(res.body).toMatchObject({ persons: { created: 1, existing: 0 }, links: { created: 2, existing: 0 } });
  });

  test('si el documento ya existe con otro nombre conserva el nombre cargado y avisa', async () => {
    const doc = dni();
    const [lot1, lot2] = [unique('L'), unique('L')];
    await importInto(barrioA, 'staffA', sheet('lote;nombre;documento', `${lot1};Juana Molina;${doc}`)).expect(200);
    const res = await importInto(barrioA, 'staffA', sheet('lote;nombre;documento', `${lot2};Juana M. de López;${doc}`));
    expect(res.status).toBe(200);
    expect(res.body.persons).toEqual({ created: 0, existing: 1 });
    expect(res.body.warnings).toEqual([
      {
        row: 2,
        message: `El documento ${doc} ya figura como «Juana Molina»; se conservó ese nombre`,
      },
    ]);
    expect((await lotDetail(barrioA, 'staffA', lot2)).residents[0].fullName).toBe('Juana Molina');
  });

  test('una patente que ya está en otro lote no se cambia y avisa', async () => {
    const [lot1, lot2] = [unique('L'), unique('L')];
    const car = plate();
    await importInto(barrioA, 'staffA', sheet('lote;patente', `${lot1};${car}`)).expect(200);
    const res = await importInto(barrioA, 'staffA', sheet('lote;patente', `${lot2};${car}`));
    expect(res.body.vehicles).toEqual({ created: 0, existing: 1 });
    expect(res.body.warnings).toEqual([
      { row: 2, message: `La patente ${car} ya está registrada en el lote ${lot1}; no se modificó` },
    ]);
    expect((await lotDetail(barrioA, 'staffA', lot2)).vehicles).toEqual([]);
  });

  test('si una fila tiene un error responde 400 con el detalle y no importa ninguna fila', async () => {
    const [good, bad] = [unique('L'), unique('L')];
    const res = await importInto(
      barrioA,
      'staffA',
      sheet('lote;nombre;documento', `${good};Karina Luna;${dni()}`, `${bad};Lucas Luna;12`),
    );
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      message: 'La planilla tiene errores y no se importó nada',
      errors: [{ row: 3, field: 'documento', message: 'Documento inválido' }],
    });
    const codes = (await lotsOf(barrioA, 'staffA')).map((l) => l.code);
    expect(codes).not.toContain(good);
    expect(codes).not.toContain(bad);
  });

  test('sin el texto de la planilla responde 400', async () => {
    const res = await api().post(`/communities/${barrioA}/registry/import`).set(as('staffA')).send({});
    expect(res.status).toBe(400);
  });

  test('acepta una planilla de más de 100 kB', async () => {
    const lines = ['lote;manzana;nombre;documento;vinculo'];
    for (let i = 0; i < 2500; i++) {
      lines.push(`Grande-${i};Manzana ${i % 40};Persona Número ${i} De Prueba;${60_000_000 + i};propietario`);
    }
    const csv = lines.join('\n');
    expect(csv.length).toBeGreaterThan(100_000);
    const res = await importInto(barrioB, 'staffB', csv, true);
    expect(res.status).toBe(200);
    expect(res.body.lots).toEqual({ created: 2500, existing: 0 });
  });

  describe('permisos y aislamiento', () => {
    test('un guardia no puede importar', async () => {
      const res = await importInto(barrioA, 'guardA', sheet('lote', unique('L')));
      expect(res.status).toBe(403);
    });

    test('el administrativo de un barrio no puede importar en otro', async () => {
      const lot = unique('L');
      const res = await importInto(barrioB, 'staffA', sheet('lote', lot));
      expect(res.status).toBe(403);
      expect((await lotsOf(barrioB, 'staffB')).map((l) => l.code)).not.toContain(lot);
    });

    test('sin token responde 401', async () => {
      const res = await api().post(`/communities/${barrioA}/registry/import`).send({ csv: 'lote\n1' });
      expect(res.status).toBe(401);
    });

    test('lo importado en un barrio no aparece en otro, aunque compartan código de lote y documento', async () => {
      const lot = unique('L');
      const doc = dni();
      const csv = sheet('lote;nombre;documento', `${lot};Mora Gil;${doc}`);
      await importInto(barrioA, 'staffA', csv).expect(200);
      const inB = await importInto(barrioB, 'staffB', csv);
      expect(inB.body).toMatchObject({ lots: { created: 1, existing: 0 }, persons: { created: 1, existing: 0 } });
    });
  });

  test('deja una entrada de auditoría con los totales', async () => {
    const lot = unique('L');
    await importInto(barrioA, 'staffA', sheet('lote;nombre', `${lot};Nora Rey`)).expect(200);
    const entries = await db.withCommunity(barrioA, (tx) =>
      tx.query<{ action: string; detail: Record<string, unknown> }>(
        "select action, detail from audit_log where action = 'registry.import' order by id desc limit 1",
      ),
    );
    expect(entries.rows[0].detail).toEqual({
      lots: { created: 1, existing: 0 },
      persons: { created: 1, existing: 0 },
      links: { created: 1, existing: 0 },
      vehicles: { created: 0, existing: 0 },
    });
  });

  test('el modo de prueba no deja entrada de auditoría', async () => {
    const before = await db.withCommunity(barrioA, (tx) =>
      tx.query<{ n: number }>("select count(*)::int as n from audit_log where action = 'registry.import'"),
    );
    await importInto(barrioA, 'staffA', sheet('lote', unique('L')), true).expect(200);
    const after = await db.withCommunity(barrioA, (tx) =>
      tx.query<{ n: number }>("select count(*)::int as n from audit_log where action = 'registry.import'"),
    );
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});
