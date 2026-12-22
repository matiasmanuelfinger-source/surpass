import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login } from './helpers';

/**
 * Infracciones al reglamento: la guardia (o la administración) labra el acta contra una UF, los
 * residentes de esa UF la ven en el portal y pueden mandar un descargo, y la administración la
 * resuelve: multa con monto, apercibimiento o anulada. Nada se edita ni se borra.
 */
/** JPEG mínimo: alcanza con el encabezado y el cierre para que la API lo tome como foto. */
const jpeg = (mark: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, mark, 0xff, 0xd9]);
const photoOf = (bytes: Buffer, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

describe('infracciones', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf10: string;
  let uf11: string;
  let ufAlquilada: string;
  let ufOtroBarrio: string;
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
  type View = Body & { id: string; status: string };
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
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const NOISE = { category: 'noise', description: 'Música fuerte después de la medianoche', place: 'Frente a la UF' };
  const report = async (who = 'guardA', body: Body = {}) => {
    const res = await post(who, 'infractions', { lotId: uf10, occurredAt: minutesAgo(30), ...NOISE, ...body });
    expect(res.status).toBe(201);
    return res.body as View;
  };
  const resident = async (
    userId: string,
    fullName: string,
    lotId: string,
    kind: string,
    dates: [number, number] | null = null,
  ) => {
    const [person] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrioA, fullName, userId],
    );
    await sql(
      barrioA,
      `insert into lot_links (community_id, lot_id, person_id, kind, valid_from, valid_until)
       values ($1, $2, $3, $4, current_date + $5::int, current_date + $6::int)`,
      [barrioA, lotId, person.id, kind, dates?.[0] ?? null, dates?.[1] ?? null],
    );
  };
  const newLot = async (code: string, barrio = barrioA) =>
    (await sql(barrio, 'insert into lots (community_id, code) values ($1, $2) returning id', [barrio, code]))[0].id;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio del Reglamento' });
    barrioB = await createCommunity(db);
    uf10 = await newLot('10');
    uf11 = await newLot('11');
    ufAlquilada = await newLot('12');
    ufOtroBarrio = await newLot('10', barrioB);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      rondinA: await createUser(db, { role: 'patrol_guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      cohabA: await createUser(db, { role: 'cohabitant', communityId: barrioA }),
      owner11: await createUser(db, { role: 'owner', communityId: barrioA }),
      landlord: await createUser(db, { role: 'owner', communityId: barrioA }),
      tenant: await createUser(db, { role: 'tenant', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    await resident(users.ownerA.id, 'Olga Titular', uf10, 'owner');
    await resident(users.cohabA.id, 'Coni Conviviente', uf10, 'cohabitant');
    await resident(users.owner11.id, 'Omar Once', uf11, 'owner');
    await resident(users.landlord.id, 'Lola Locadora', ufAlquilada, 'owner');
    await resident(users.tenant.id, 'Tito Inquilino', ufAlquilada, 'tenant', [-30, 300]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el acta', () => {
    test('la guardia labra el acta contra una UF y queda auditada', async () => {
      const occurredAt = minutesAgo(45);
      const res = await post('guardA', 'infractions', {
        lotId: uf10,
        occurredAt,
        ...NOISE,
        description: '  Música fuerte después de la medianoche ',
        plate: 'ab 123 cd',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        lotId: uf10,
        lotCode: '10',
        category: 'noise',
        occurredAt,
        place: 'Frente a la UF',
        description: 'Música fuerte después de la medianoche',
        plate: 'AB123CD',
        reportedByName: 'Usuario de Prueba',
        status: 'pending',
        appeal: null,
        decision: null,
      });
      const audit = (await auditOf('infraction.report')).find((a) => a.detail.infractionId === res.body.id);
      expect(audit).toMatchObject({ actor_user_id: users.guardA.id, detail: { lotId: uf10, category: 'noise' } });
    });

    test('el lugar y la patente son opcionales', async () => {
      const made = await report('guardA', { place: '', plate: '' });
      expect(made).toMatchObject({ place: null, plate: null });
    });

    test('también la labran el rondín, el supervisor, el jefe y la administración; un vecino no', async () => {
      for (const who of ['rondinA', 'chiefA', 'staffA', 'adminA']) await report(who);
      const res = await post('ownerA', 'infractions', { lotId: uf11, occurredAt: minutesAgo(5), ...NOISE });
      expect(res.status).toBe(403);
    });

    test.each([
      [
        { occurredAt: new Date(Date.now() + 60 * 60_000).toISOString() },
        'La hora de la infracción no puede ser futura.',
      ],
      [{ occurredAt: minutesAgo(31 * 24 * 60) }, 'Solo se cargan infracciones de los últimos 30 días.'],
      [{ description: '   ' }, 'Contá qué pasó.'],
      [{ category: 'mala_onda' }, null],
      [{ occurredAt: 'ayer' }, null],
    ])('rechaza un acta mal cargada: %j', async (change, message) => {
      const res = await post('guardA', 'infractions', { lotId: uf10, occurredAt: minutesAgo(10), ...NOISE, ...change });
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('quien labra actas ve la lista de UF para elegir, solo con su número', async () => {
      const lots = (await get('rondinA', 'infractions/lots').expect(200)).body as Record<string, unknown>[];
      expect(lots.map((l) => l.code)).toEqual(['10', '11', '12']);
      expect(Object.keys(lots[0]).sort()).toEqual(['code', 'id']);
      await get('ownerA', 'infractions/lots').expect(403);
    });

    test('la UF tiene que ser de este barrio', async () => {
      for (const lotId of [ufOtroBarrio, randomUUID()]) {
        const res = await post('guardA', 'infractions', { lotId, occurredAt: minutesAgo(10), ...NOISE });
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Esa UF no existe en este barrio.');
      }
    });
  });

  describe('la lista de la administración', () => {
    test('lo pendiente va primero, el más viejo arriba; con «todas» se ven también las resueltas', async () => {
      const older = await report('guardA', { occurredAt: minutesAgo(600) });
      const decided = await report('guardA');
      await post('adminA', `infractions/${decided.id}/decision`, { outcome: 'warning', reason: 'Primera vez' }).expect(
        201,
      );
      const pending = (await get('adminA', 'infractions').expect(200)).body as View[];
      expect(pending.every((i) => i.status === 'pending' || i.status === 'appealed')).toBe(true);
      expect(pending.map((i) => i.id)).toContain(older.id);
      expect(pending.map((i) => i.id)).not.toContain(decided.id);
      const all = (await get('adminA', 'infractions?status=all').expect(200)).body as View[];
      expect(all.map((i) => i.id)).toContain(decided.id);
    });

    test('la ven la administración, su personal y el jefe; la guardia y los vecinos no', async () => {
      for (const who of ['staffA', 'chiefA']) await get(who, 'infractions').expect(200);
      for (const who of ['guardA', 'rondinA', 'ownerA']) await get(who, 'infractions').expect(403);
    });

    test('otro barrio no ve estas actas', async () => {
      await report();
      const res = await get('adminB', 'infractions?status=all', barrioB).expect(200);
      expect(res.body).toEqual([]);
    });
  });

  describe('el vecino', () => {
    test('los residentes de la UF ven sus actas; los de otra UF no', async () => {
      const made = await report();
      for (const who of ['ownerA', 'cohabA']) {
        const mine = (await get(who, 'infractions/mine').expect(200)).body as View[];
        expect(mine.map((i) => i.id)).toContain(made.id);
        await get(who, `infractions/${made.id}`).expect(200);
      }
      const other = (await get('owner11', 'infractions/mine').expect(200)).body as View[];
      expect(other.map((i) => i.id)).not.toContain(made.id);
      await get('owner11', `infractions/${made.id}`).expect(404);
      await get('guardA', `infractions/${made.id}`).expect(403);
    });

    test('quien trabaja en una UF (empleada) no ve sus actas', async () => {
      const made = await report('guardA', { lotId: uf11 });
      await sql(
        barrioA,
        `insert into lot_links (community_id, lot_id, person_id, kind)
         select $1, $2, id, 'employee' from persons where user_id = $3`,
        [barrioA, uf11, users.cohabA.id],
      );
      const mine = (await get('cohabA', 'infractions/mine').expect(200)).body as View[];
      expect(mine.map((i) => i.id)).not.toContain(made.id);
      await get('cohabA', `infractions/${made.id}`).expect(404);
    });

    test('en una UF alquilada las ve el inquilino, no el propietario', async () => {
      const made = await report('guardA', { lotId: ufAlquilada });
      expect(((await get('tenant', 'infractions/mine').expect(200)).body as View[]).map((i) => i.id)).toContain(
        made.id,
      );
      expect(((await get('landlord', 'infractions/mine').expect(200)).body as View[]).map((i) => i.id)).not.toContain(
        made.id,
      );
    });

    test('un residente manda un descargo, una sola vez, y queda auditado', async () => {
      const made = await report();
      const res = await post('cohabA', `infractions/${made.id}/appeal`, {
        text: ' Fue un cumpleaños, ya bajamos la música ',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'appealed',
        appeal: { authorName: 'Coni Conviviente', text: 'Fue un cumpleaños, ya bajamos la música' },
      });
      const again = await post('ownerA', `infractions/${made.id}/appeal`, { text: 'Otra versión' });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa infracción ya tiene descargo.');
      const audit = (await auditOf('infraction.appeal')).find((a) => a.detail.infractionId === made.id);
      expect(audit).toMatchObject({ actor_user_id: users.cohabA.id });
    });

    test('el descargo lo manda solo un residente de esa UF, con texto', async () => {
      const made = await report();
      await post('owner11', `infractions/${made.id}/appeal`, { text: 'No fui yo' }).expect(404);
      await post('guardA', `infractions/${made.id}/appeal`, { text: 'No fui yo' }).expect(403);
      await post('ownerA', `infractions/${made.id}/appeal`, { text: '  ' }).expect(400);
    });
  });

  describe('la resolución', () => {
    test('la administración aplica una multa con monto y motivo, y queda auditada', async () => {
      const made = await report();
      const res = await post('adminA', `infractions/${made.id}/decision`, {
        outcome: 'fined',
        fineAmount: 50000.5,
        reason: 'Reincidencia en ruidos molestos',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'fined',
        decision: {
          outcome: 'fined',
          fineAmount: 50000.5,
          reason: 'Reincidencia en ruidos molestos',
          decidedByName: 'Usuario de Prueba',
        },
      });
      const audit = (await auditOf('infraction.decide')).find((a) => a.detail.infractionId === made.id);
      expect(audit).toMatchObject({
        actor_user_id: users.adminA.id,
        detail: { outcome: 'fined', fineAmount: 50000.5 },
      });
    });

    test('un apercibimiento o una anulación no llevan monto', async () => {
      const warned = await report();
      const res = await post('adminA', `infractions/${warned.id}/decision`, {
        outcome: 'warning',
        reason: 'Primera vez',
      });
      expect(res.body).toMatchObject({ status: 'warning', decision: { fineAmount: null } });
      const dismissed = await report();
      const res2 = await post('adminA', `infractions/${dismissed.id}/decision`, {
        outcome: 'dismissed',
        reason: 'No era esa UF',
      });
      expect(res2.body.status).toBe('dismissed');
    });

    test.each([
      [{ outcome: 'fined', reason: 'Sin monto' }, 'Poné el monto de la multa.'],
      [{ outcome: 'fined', fineAmount: 0, reason: 'Monto cero' }, 'Poné el monto de la multa.'],
      [{ outcome: 'warning', fineAmount: 1000, reason: 'Con monto' }, 'Solo la multa lleva monto.'],
      [{ outcome: 'warning', reason: ' ' }, 'Escribí el motivo.'],
      [{ outcome: 'perdonada', reason: 'x' }, null],
    ])('rechaza una resolución mal cargada: %j', async (body, message) => {
      const made = await report();
      const res = await post('adminA', `infractions/${made.id}/decision`, body);
      expect(res.status).toBe(400);
      if (message) expect(JSON.stringify(res.body)).toContain(message);
    });

    test('se resuelve una sola vez, y después no admite descargo', async () => {
      const made = await report();
      await post('adminA', `infractions/${made.id}/decision`, { outcome: 'warning', reason: 'Primera vez' }).expect(
        201,
      );
      const again = await post('adminA', `infractions/${made.id}/decision`, {
        outcome: 'dismissed',
        reason: 'Cambio de idea',
      });
      expect(again.status).toBe(409);
      expect(again.body.message).toBe('Esa infracción ya está resuelta.');
      const late = await post('ownerA', `infractions/${made.id}/appeal`, { text: 'Llego tarde' });
      expect(late.status).toBe(409);
      expect(late.body.message).toBe('Esa infracción ya está resuelta: el descargo ya no se puede mandar.');
    });

    test('resuelve solo la administración: el jefe y el personal no', async () => {
      const made = await report();
      for (const who of ['chiefA', 'staffA', 'guardA']) {
        await post(who, `infractions/${made.id}/decision`, { outcome: 'warning', reason: 'x' }).expect(403);
      }
      await post('adminA', `infractions/${randomUUID()}/decision`, { outcome: 'warning', reason: 'x' }).expect(404);
    });

    test('un acta, su descargo y su resolución no se modifican ni se borran', async () => {
      const made = await report();
      for (const statement of [
        `update infractions set description = 'otra cosa' where id = '${made.id}'`,
        `delete from infractions where id = '${made.id}'`,
      ]) {
        await expect(sql(barrioA, statement)).rejects.toThrow();
      }
    });
  });

  describe('fotos del acta', () => {
    const photoAt = (who: string, id: string, position: number, barrio = barrioA) =>
      api().get(`${base(barrio)}/infractions/${id}/photos/${position}`).set(as(who)).buffer(true);

    test('la guardia adjunta fotos al labrar el acta; la administración y los vecinos de la UF las ven', async () => {
      const acta = await report('guardA', { photos: [photoOf(jpeg(1)), photoOf(jpeg(2)), photoOf(jpeg(3))] });
      expect(acta.photos).toBe(3);
      const third = await photoAt('adminA', acta.id, 3).expect(200);
      expect(third.headers['content-type']).toBe('image/jpeg');
      expect(third.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(third.body, jpeg(3))).toBe(0);
      // La UF que recibe el acta ve la prueba, para poder hacer su descargo.
      expect((await photoAt('ownerA', acta.id, 1)).status).toBe(200);
      expect((await photoAt('chiefA', acta.id, 1)).status).toBe(200);
      const audit = (await auditOf('infraction.report')).find((a) => a.detail.infractionId === acta.id);
      expect(audit?.detail).toMatchObject({ photos: 3 });
    });

    test('sin fotos el acta dice 0', async () => {
      expect((await report()).photos).toBe(0);
    });

    test('más de 3 fotos no se aceptan', async () => {
      const res = await post('guardA', 'infractions', {
        lotId: uf10,
        occurredAt: minutesAgo(10),
        ...NOISE,
        photos: [1, 2, 3, 4].map((n) => photoOf(jpeg(n))),
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Hasta 3 fotos por acta');
    });

    test('otra UF, la guardia y otro barrio no las ven', async () => {
      const acta = await report('guardA', { photos: [photoOf(jpeg(4))] });
      expect((await photoAt('owner11', acta.id, 1)).status).toBe(404);
      expect((await photoAt('guardA', acta.id, 1)).status).toBe(403);
      expect((await photoAt('adminB', acta.id, 1)).status).toBe(403);
      expect((await photoAt('adminA', acta.id, 2)).status).toBe(404);
      expect((await photoAt('adminA', acta.id, 0)).status).toBe(400);
    });

    test('una foto del acta no se cambia ni se borra', async () => {
      const acta = await report('guardA', { photos: [photoOf(jpeg(5))] });
      await expect(sql(barrioA, 'delete from infraction_photos where infraction_id = $1', [acta.id])).rejects.toThrow();
    });
  });
  describe('fotos del descargo', () => {
    const appealPhoto = (who: string, id: string, position: number, barrio = barrioA) =>
      api().get(`${base(barrio)}/infractions/${id}/appeal-photos/${position}`).set(as(who)).buffer(true);

    test('el vecino adjunta fotos a su descargo; la administración y su UF las ven', async () => {
      const acta = await report();
      expect(acta.appealPhotos).toBe(0);
      const res = await post('ownerA', `infractions/${acta.id}/appeal`, {
        text: 'Estaba el auto de la visita',
        photos: [photoOf(jpeg(6)), photoOf(jpeg(7))],
      });
      expect(res.status).toBe(201);
      expect(res.body.appealPhotos).toBe(2);
      const second = await appealPhoto('adminA', acta.id, 2).expect(200);
      expect(second.headers['content-type']).toBe('image/jpeg');
      expect(second.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(second.body, jpeg(7))).toBe(0);
      expect((await appealPhoto('cohabA', acta.id, 1)).status).toBe(200);
      const staffView = await api().get(`${base(barrioA)}/infractions/${acta.id}`).set(as('adminA')).expect(200);
      expect(staffView.body.appealPhotos).toBe(2);
      const audit = (await auditOf('infraction.appeal')).find((a) => a.detail.infractionId === acta.id);
      expect(audit?.detail).toMatchObject({ photos: 2 });
    });

    test('más de 3 fotos o una foto mala no dejan mandar el descargo', async () => {
      const acta = await report();
      const many = await post('ownerA', `infractions/${acta.id}/appeal`, {
        text: 'Muchas fotos',
        photos: [1, 2, 3, 4].map((n) => photoOf(jpeg(n))),
      });
      expect(many.status).toBe(400);
      expect(JSON.stringify(many.body)).toContain('Hasta 3 fotos por descargo');
      const bad = await post('ownerA', `infractions/${acta.id}/appeal`, {
        text: 'Foto rota',
        photos: [photoOf(Buffer.from('no es una foto'), 'image/png')],
      });
      expect(bad.status).toBe(400);
      expect((await api().get(`${base(barrioA)}/infractions/${acta.id}`).set(as('adminA'))).body.appeal).toBeNull();
    });

    test('otra UF, la guardia y otro barrio no las ven; no se borran', async () => {
      const acta = await report();
      await post('ownerA', `infractions/${acta.id}/appeal`, { text: 'Con foto', photos: [photoOf(jpeg(8))] }).expect(
        201,
      );
      expect((await appealPhoto('owner11', acta.id, 1)).status).toBe(404);
      expect((await appealPhoto('guardA', acta.id, 1)).status).toBe(403);
      expect((await appealPhoto('adminB', acta.id, 1)).status).toBe(403);
      expect((await appealPhoto('adminA', acta.id, 2)).status).toBe(404);
      expect((await appealPhoto('adminA', acta.id, 4)).status).toBe(400);
      await expect(
        sql(barrioA, 'delete from infraction_appeal_photos where infraction_id = $1', [acta.id]),
      ).rejects.toThrow();
    });
  });
});
