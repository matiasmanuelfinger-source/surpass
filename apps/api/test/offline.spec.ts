import { INestApplication } from '@nestjs/common';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { CredentialCodes } from '../src/authorizations/credential-codes';
import request from 'supertest';
import { addDays, localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { MOVEMENT_SELECT } from '../src/guard/guard-data';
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
 * Puesto sin internet: con el turno abierto, el puesto baja un paquete con lo que necesita para
 * decidir solo (padrón vigente, invitaciones, obras, eventos, bloqueos y quién está adentro). Sin
 * conexión registra en la computadora, y al volver sube los movimientos con la hora en que pasaron.
 * La API los verifica: lo que no puede verificar lo registra igual, marcado para el supervisor.
 */
describe('puesto sin internet', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf40: string;
  let uf41: string;
  let olgaId: string;
  let vitoId: string;
  let shiftStart: Date;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  let dniSeq = 0;
  const dni = () => String(32_000_000 + (Date.now() % 100_000) * 10 + (dniSeq++ % 1000)).slice(0, 8);
  const fromBase32 = (text: string) => {
    const out: number[] = [];
    let bits = 0;
    let value = 0;
    for (const c of text) {
      value = (value << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);
      bits += 5;
      if (bits >= 8) {
        out.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    return Buffer.from(out);
  };
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

  type Body = Record<string, unknown>;
  type Result = { clientId: string; status: string; movementId: string | null; message: string | null };
  const pkg = async (who = 'guardA') => api().get(`${base()}/guard/offline-package`).set(as(who));
  const sync = (records: Body[], who = 'guardA') =>
    api().post(`${base()}/movements/offline`).set(as(who)).send({ records });
  const syncOk = async (records: Body[]) => {
    const res = await sync(records);
    expect(res.status).toBe(201);
    return res.body.results as Result[];
  };
  const entry = (over: Body = {}): Body => ({
    clientId: randomUUID(),
    kind: 'entry',
    occurredAt: minutesAgo(10),
    lotId: uf40,
    basis: 'registry',
    ...over,
  });
  const visitor = (name = 'Visita ' + unique('v')) => ({ fullName: name, documentNumber: dni() });
  const movement = async (id: string) => (await sql<Body>(barrioA, `${MOVEMENT_SELECT} where m.id = $1`, [id]))[0];
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown>; actor_user_id: string }>(
      barrioA,
      'select detail, actor_user_id from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );
  const person = async (fullName: string, lotId: string, kind: string, over: Body = {}) => {
    const [p] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number, phone, user_id) values ($1, $2, $3, $4, $5) returning id',
      [barrioA, fullName, over.documentNumber ?? dni(), over.phone ?? null, over.userId ?? null],
    );
    await sql(
      barrioA,
      'insert into lot_links (community_id, lot_id, person_id, kind, valid_until) values ($1, $2, $3, $4, $5)',
      [barrioA, lotId, p.id, kind, over.validUntil ?? null],
    );
    return p.id;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio Sin Señal' });
    barrioB = await createCommunity(db);
    [{ id: uf40 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '40',
    ]);
    [{ id: uf41 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '41',
    ]);
    Object.assign(users, {
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      supervisorA: await createUser(db, { role: 'shift_supervisor', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      guard2A: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      guardB: await createUser(db, { role: 'guard', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    olgaId = await person('Olga Cuarenta', uf40, 'owner', { phone: '11 5555-4040', userId: users.ownerA.id });
    vitoId = await person('Vito Vencido', uf41, 'tenant', { validUntil: addDays(today, -10) });
    await sql(barrioA, 'insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4)', [
      barrioA,
      uf40,
      olgaId,
      'AB123CD',
    ]);
    await sql(barrioA, 'insert into vehicles (community_id, lot_id, person_id, plate) values ($1, $2, $3, $4)', [
      barrioA,
      uf41,
      vitoId,
      'VV999VV',
    ]);
    const gate = await createGate(db, barrioA, 'Acceso principal');
    const posts = [];
    for (const name of ['Puesto 1', 'Puesto 2']) {
      posts.push(
        (
          await sql(barrioA, 'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
            barrioA,
            gate,
            name,
          ])
        )[0].id,
      );
    }
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: posts[0] }).expect(201);
    await api().post(`${base()}/shifts`).set(as('guard2A')).send({ guardPostId: posts[1] }).expect(201);
    // El turno empezó hace seis horas: lo que se registró sin conexión cae dentro.
    [{ started_at: shiftStart }] = await sql<{ started_at: Date }>(
      barrioA,
      "update shifts set started_at = now() - interval '6 hours' where user_id = $1 returning started_at",
      [users.guardA.id],
    );
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('el paquete del puesto', () => {
    test('con el turno abierto, el puesto baja lo que necesita para decidir sin conexión y queda auditado', async () => {
      const invitation = await api()
        .post(`${base()}/lots/${uf40}/authorizations`)
        .set(as('ownerA'))
        .send({ kind: 'single', guestName: 'Ines Invitada', guestDocument: dni(), date: today });
      expect(invitation.status).toBe(201);
      const blocked = dni();
      await api()
        .post(`${base()}/blocks`)
        .set(as('chiefA'))
        .send({ fullName: 'Bruno Bloqueado', documentNumber: blocked, reason: 'Robó en una obra' })
        .expect(201);
      const res = await pkg();
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const body = res.body;
      expect(new Date(body.generatedAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
      expect(body.lots).toEqual(expect.arrayContaining([{ lotId: uf40, code: '40' }]));
      expect(body.persons).toContainEqual(
        expect.objectContaining({
          personId: olgaId,
          fullName: 'Olga Cuarenta',
          phone: '11 5555-4040',
          links: [{ lotId: uf40, lotCode: '40', kind: 'owner', resident: true }],
        }),
      );
      expect(body.vehicles).toContainEqual(expect.objectContaining({ plate: 'AB123CD', personId: olgaId }));
      expect(body.authorizations.map((a: Body) => a.authorizationId)).toContain(invitation.body.id);
      // Sin conexión, el QR se reconoce por su credencial: la firma la verifica la API al subirlo.
      const credentials = await sql(barrioA, 'select id from credentials where authorization_id = $1', [
        invitation.body.id,
      ]);
      expect(credentials).toHaveLength(1);
      expect(body.authorizations.find((a: Body) => a.authorizationId === invitation.body.id).credentialIds).toEqual([
        credentials[0].id,
      ]);
      // Con la clave pública el puesto verifica la firma del QR sin conexión.
      const codes = app.get(CredentialCodes);
      const qr = codes.qrText({ credentialId: credentials[0].id, communityId: barrioA, expiresAt: null });
      const signed = fromBase32(qr.slice(3));
      const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: body.qrPublicKey }, format: 'jwk' });
      expect(verify(null, Buffer.concat([Buffer.from('SP1'), signed.subarray(0, 36)]), key, signed.subarray(36))).toBe(true);
      expect(body.communityId).toBe(barrioA);
      expect(body.blocks.map((b: Body) => b.documentNumber)).toContain(blocked);
      for (const key of ['workers', 'eventGuests', 'inside']) expect(Array.isArray(body[key])).toBe(true);
      expect((await auditOf('guard.offline_package')).at(-1)).toMatchObject({
        actor_user_id: users.guardA.id,
        detail: { persons: body.persons.length },
      });
    });

    test('lleva las reservas confirmadas que todavía no terminaron, de acá a 24 horas', async () => {
      const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
      const book = async (name: string, from: number, to: number, cancelled = false) => {
        const [{ id: amenityId }] = await sql(
          barrioA,
          `insert into amenities (community_id, name, opens_at, closes_at, created_by)
           values ($1, $2, '00:00', '23:30', $3) returning id`,
          [barrioA, name, users.guardA.id],
        );
        const [row] = await sql(
          barrioA,
          `insert into amenity_bookings (community_id, amenity_id, lot_id, starts_at, ends_at, note, booked_by,
                                         booked_by_person_id, booked_by_name, cancelled_at, cancelled_by, cancelled_by_name)
           values ($1, $2, $3, $4, $5, 'Cumpleaños', $6, $7, 'Olga Cuarenta',
                   case when $8 then now() end, case when $8 then $6::uuid end, case when $8 then 'Olga' end)
           returning id`,
          [barrioA, amenityId, uf40, hoursFromNow(from), hoursFromNow(to), users.guardA.id, olgaId, cancelled],
        );
        return row.id;
      };
      const soon = await book(unique('SUM'), 2, 4);
      const inUse = await book(unique('Cancha'), -1, 1);
      const ended = await book(unique('Quincho'), -5, -3);
      const cancelled = await book(unique('Pileta'), 3, 5, true);
      const later = await book(unique('Gimnasio'), 30, 31);
      const body = (await pkg()).body;
      const ids = body.bookings.map((b: Body) => b.id);
      expect(ids).toEqual(expect.arrayContaining([soon, inUse]));
      for (const id of [ended, cancelled, later]) expect(ids).not.toContain(id);
      expect(body.bookings.find((b: Body) => b.id === soon)).toMatchObject({
        lotCode: '40',
        bookedByName: 'Olga Cuarenta',
        note: 'Cumpleaños',
        state: 'upcoming',
      });
      expect((await auditOf('guard.offline_package')).at(-1)?.detail).toMatchObject({
        bookings: body.bookings.length,
      });
    });

    test('no lleva a quien ya no está vigente en el padrón ni nada de otro barrio', async () => {
      const body = (await pkg()).body;
      expect(body.persons.map((p: Body) => p.personId)).not.toContain(vitoId);
      expect(body.vehicles.map((v: Body) => v.plate)).not.toContain('VV999VV');
      const [{ id: other }] = await sql(barrioB, 'insert into lots (community_id, code) values ($1, $2) returning id', [
        barrioB,
        '40',
      ]);
      expect(body.lots.map((l: Body) => l.lotId)).not.toContain(other);
    });

    test('sin turno abierto no se baja; el residente y la administración no lo bajan', async () => {
      const res = await pkg('supervisorA');
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Primero tomá un puesto para empezar tu turno.');
      expect((await pkg('ownerA')).status).toBe(403);
      expect((await pkg('adminA')).status).toBe(403);
    });
  });

  describe('subir lo registrado sin conexión', () => {
    test('un residente que entró sin conexión se sube con la hora en que pasó', async () => {
      const at = minutesAgo(25);
      const [result] = await syncOk([entry({ personId: olgaId, occurredAt: at })]);
      expect(result).toMatchObject({ status: 'recorded', message: null });
      const m = await movement(result.movementId!);
      expect(m).toMatchObject({
        direction: 'entry',
        category: 'resident',
        basis: 'registry',
        personId: olgaId,
        lotId: uf40,
        recordedOffline: true,
        guardPostName: 'Puesto 1',
      });
      expect(new Date(m.occurredAt as string).toISOString()).toBe(at);
      expect((await auditOf('movement.entry')).at(-1)).toMatchObject({
        actor_user_id: users.guardA.id,
        detail: { basis: 'registry', offline: true },
      });
    });

    test('subir dos veces lo mismo no lo duplica', async () => {
      const record = entry({ visitor: visitor(), basis: 'phone', answeredByPersonId: olgaId });
      const [first] = await syncOk([record]);
      const [again] = await syncOk([record]);
      expect(again).toMatchObject({ status: 'already', movementId: first.movementId });
      const rows = await sql(barrioA, 'select id from movements where offline_client_id = $1', [record.clientId]);
      expect(rows).toHaveLength(1);
    });

    test('una visita que autorizó la UF por teléfono queda asentada con quien atendió', async () => {
      const [result] = await syncOk([
        entry({ visitor: visitor('Pepe Plomero'), basis: 'phone', answeredByPersonId: olgaId, category: 'service' }),
      ]);
      expect(result.status).toBe('recorded');
      expect(await movement(result.movementId!)).toMatchObject({
        basis: 'consultation',
        category: 'service',
        approvedBy: 'Olga Cuarenta',
        approvalChannel: 'phone',
        maxStayMinutes: 240,
      });
    });

    test('una invitación, una obra y un evento se verifican igual que en línea', async () => {
      const guestDoc = dni();
      const invitation = (
        await api()
          .post(`${base()}/lots/${uf40}/authorizations`)
          .set(as('ownerA'))
          .send({
            kind: 'range',
            guestName: 'Rita Rango',
            guestDocument: guestDoc,
            validFrom: today,
            validUntil: addDays(today, 2),
          })
          .expect(201)
      ).body;
      const work = (
        await api()
          .post(`${base()}/works`)
          .set(as('adminA'))
          .send({
            lotId: uf40,
            description: 'Pileta',
            contractor: 'Piletas SA',
            validFrom: today,
            validUntil: addDays(today, 30),
            weekdays: [1, 2, 3, 4, 5, 6, 7],
            timeFrom: '00:00',
            timeUntil: '23:59',
          })
          .expect(201)
      ).body;
      const workerDoc = dni();
      const worker = (
        await api()
          .post(`${base()}/works/${work.id}/workers`)
          .set(as('adminA'))
          .send({ fullName: 'Walter Obrero', documentNumber: workerDoc, insuranceUntil: addDays(today, 30) })
          .expect(201)
      ).body;
      const event = (
        await api()
          .post(`${base()}/lots/${uf40}/events`)
          .set(as('ownerA'))
          .send({
            title: 'Asado',
            date: addDays(today, 1),
            timeFrom: '20:00',
            timeUntil: '23:00',
            guests: [{ fullName: 'Eli Evento' }],
          })
          .expect(201)
      ).body;
      await sql(
        barrioA,
        "update events set starts_at = now() - interval '1 hour', ends_at = now() + interval '3 hours' where id = $1",
        [event.id],
      );
      const results = await syncOk([
        entry({
          visitor: { fullName: 'Rita Rango', documentNumber: guestDoc },
          basis: 'authorization',
          authorizationId: invitation.id,
        }),
        entry({
          visitor: { fullName: 'Walter Obrero', documentNumber: workerDoc },
          basis: 'work',
          workerId: worker.id,
        }),
        entry({
          visitor: { fullName: 'Eli Evento', documentNumber: dni() },
          basis: 'event',
          eventGuestId: event.guests[0].id,
        }),
      ]);
      expect(results.map((r) => r.status)).toEqual(['recorded', 'recorded', 'recorded']);
      const [a, w, e] = await Promise.all(results.map((r) => movement(r.movementId!)));
      expect(a).toMatchObject({ basis: 'authorization', authorizationId: invitation.id });
      expect(w).toMatchObject({ basis: 'work', workerId: worker.id, category: 'provider' });
      expect(e).toMatchObject({ basis: 'event', eventGuestId: event.guests[0].id });
    });

    test('lo que no se puede verificar se registra igual y queda marcado para el supervisor', async () => {
      const [result] = await syncOk([entry({ personId: vitoId, lotId: uf41 })]);
      expect(result).toMatchObject({ status: 'flagged' });
      expect(result.message).toBe('No figura como residente vigente de la UF 41.');
      expect(await movement(result.movementId!)).toMatchObject({
        basis: 'offline',
        reviewFlags: ['offline_unverified'],
        notes: 'Registrado sin conexión. No se pudo verificar: No figura como residente vigente de la UF 41.',
        recordedOffline: true,
      });
    });

    test('en la planilla de movimientos lo que no se pudo verificar se lee así', async () => {
      const occurredAt = minutesAgo(10);
      const [result] = await syncOk([entry({ personId: vitoId, lotId: uf41, occurredAt })]);
      // Pasada la medianoche, hace diez minutos fue ayer: se pide desde el día del registro.
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
        new Date(occurredAt as string),
      );
      const res = await api()
        .get(`${base()}/reports/movements/export`)
        .query({ from: day, to: localToday(), lot: '41' })
        .set(as('adminA'))
        .buffer(true);
      expect(res.status).toBe(200);
      expect(result.status).toBe('flagged');
      const line = res.text.split('\r\n').find((l) => l.includes(';Ingreso;') && l.includes('Vito Vencido'))!;
      expect(line).toContain(';Sin conexión, sin verificar;');
    });

    test('una invitación que ya no sirve también queda marcada, con el motivo', async () => {
      const invitation = (
        await api()
          .post(`${base()}/lots/${uf40}/authorizations`)
          .set(as('ownerA'))
          .send({ kind: 'single', guestName: 'Ana Anulada', guestDocument: dni(), date: today })
          .expect(201)
      ).body;
      await api().post(`${base()}/authorizations/${invitation.id}/revoke`).set(as('ownerA')).expect(200);
      const [result] = await syncOk([
        entry({
          visitor: { fullName: 'Ana Anulada', documentNumber: invitation.guestDocument },
          basis: 'authorization',
          authorizationId: invitation.id,
        }),
      ]);
      expect(result).toMatchObject({ status: 'flagged', message: 'Esa invitación fue anulada por quien la creó.' });
    });

    test('alguien bloqueado que entró sin conexión queda marcado y el intento en la auditoría', async () => {
      const doc = dni();
      await api()
        .post(`${base()}/blocks`)
        .set(as('chiefA'))
        .send({ fullName: 'Beto Bloqueado', documentNumber: doc, reason: 'Amenazó al guardia' })
        .expect(201);
      const [result] = await syncOk([
        entry({
          visitor: { fullName: 'Beto Bloqueado', documentNumber: doc },
          basis: 'phone',
          answeredByPersonId: olgaId,
        }),
      ]);
      expect(result.status).toBe('flagged');
      expect(result.message).toBe('Tenía prohibido el ingreso: Amenazó al guardia.');
      expect((await movement(result.movementId!)).reviewFlags).toEqual(['offline_blocked']);
      expect((await auditOf('block.hit')).at(-1)).toMatchObject({ detail: { offline: true } });
    });

    test('la salida de un ingreso registrado sin conexión se sube en el mismo envío', async () => {
      const first = entry({
        visitor: visitor('Sole Salida'),
        basis: 'phone',
        answeredByPersonId: olgaId,
        occurredAt: minutesAgo(40),
      });
      const exit = { clientId: randomUUID(), kind: 'exit', occurredAt: minutesAgo(5), entryClientId: first.clientId };
      const [, out] = await syncOk([first, exit]);
      expect(out.status).toBe('recorded');
      const m = await movement(out.movementId!);
      expect(m).toMatchObject({ direction: 'exit', fullName: 'Sole Salida', recordedOffline: true });
      const inside = (await api().get(`${base()}/movements/inside`).set(as('guardA')).expect(200)).body as Body[];
      expect(inside.map((i) => i.fullName)).not.toContain('Sole Salida');
    });

    test('si ya salió por otro puesto, la salida no se duplica', async () => {
      const [{ movementId }] = await syncOk([
        entry({ visitor: visitor(), basis: 'phone', answeredByPersonId: olgaId }),
      ]);
      await api().post(`${base()}/movements/exits`).set(as('guard2A')).send({ entryId: movementId }).expect(201);
      const [result] = await syncOk([
        { clientId: randomUUID(), kind: 'exit', occurredAt: minutesAgo(1), entryId: movementId },
      ]);
      expect(result).toMatchObject({ status: 'skipped', movementId: null, message: 'Ya tenía la salida registrada.' });
    });

    test('un residente sale sin conexión sin un ingreso registrado', async () => {
      const [result] = await syncOk([
        { clientId: randomUUID(), kind: 'exit', occurredAt: minutesAgo(3), personId: olgaId, lotId: uf40 },
      ]);
      expect(result.status).toBe('recorded');
      expect(await movement(result.movementId!)).toMatchObject({
        direction: 'exit',
        category: 'resident',
        personId: olgaId,
      });
    });

    test('el ingreso de alguien que figuraba adentro cierra su estadía anterior', async () => {
      const who = visitor();
      const [first] = await syncOk([
        entry({ visitor: who, basis: 'phone', answeredByPersonId: olgaId, occurredAt: minutesAgo(50) }),
      ]);
      const [second] = await syncOk([
        entry({ visitor: who, basis: 'phone', answeredByPersonId: olgaId, occurredAt: minutesAgo(20) }),
      ]);
      expect(second.status).toBe('recorded');
      const closing = await sql<{ method: string }>(
        barrioA,
        "select method from movements where entry_origin_id = $1 and direction = 'exit'",
        [first.movementId],
      );
      expect(closing).toEqual([{ method: 'regularization' }]);
    });

    test('una hora que no tiene sentido no se acepta, y el resto del envío sí', async () => {
      const results = await syncOk([
        entry({ personId: olgaId, occurredAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
        entry({ personId: olgaId, occurredAt: minutesAgo(73 * 60) }),
        entry({ personId: olgaId, occurredAt: new Date(shiftStart.getTime() - 60_000).toISOString() }),
        entry({ personId: olgaId, occurredAt: minutesAgo(2) }),
      ]);
      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'recorded']);
      expect(results[0].message).toBe(
        'La hora es posterior a este momento: revisá el reloj de la computadora del puesto.',
      );
      expect(results[1].message).toBe('Pasaron más de 72 horas: registralo a mano con el supervisor.');
      expect(results[2].message).toBe('No tenías un turno abierto a esa hora.');
      expect(results[0].movementId).toBeNull();
    });

    test('un ingreso o una UF de otro barrio no existen acá', async () => {
      const [{ id: lotB }] = await sql(barrioB, 'insert into lots (community_id, code) values ($1, $2) returning id', [
        barrioB,
        '99',
      ]);
      const [result] = await syncOk([
        entry({ visitor: visitor(), lotId: lotB, basis: 'phone', answeredByPersonId: olgaId }),
      ]);
      expect(result).toMatchObject({ status: 'rejected', message: 'La UF no existe en este barrio' });
    });

    test('el residente, la administración y quien no tiene turno no suben movimientos', async () => {
      expect((await sync([entry({ personId: olgaId })], 'ownerA')).status).toBe(403);
      expect((await sync([entry({ personId: olgaId })], 'adminA')).status).toBe(403);
      expect((await sync([entry({ personId: olgaId })], 'supervisorA')).status).toBe(409);
    });

    test('pide datos completos y no más de 200 por envío', async () => {
      await sync([{ kind: 'entry' }]).expect(400);
      await sync([entry({ basis: 'phone', visitor: visitor() })]).expect(400);
      await sync(Array.from({ length: 201 }, () => entry({ personId: olgaId }))).expect(400);
    });
  });
});
