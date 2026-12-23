import { INestApplication } from '@nestjs/common';
import { Database } from '../src/db/database';
import { PushMessage, PushService } from '../src/push/push.service';
import { StaffAlerts } from '../src/push/staff-alerts';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser } from './helpers';

/**
 * Avisos al teléfono de quien manda en la guardia: alguien del cuadrante no tomó su turno (a los 10
 * minutos de la hora) o una ronda programada no se hizo (a los 30 minutos). La API mira cada
 * minuto, avisa una sola vez cada cosa y solo a la administración y al jefe de seguridad del barrio.
 */
describe('avisos de faltas y rondas sin hacer', () => {
  let app: INestApplication;
  let db: Database;
  let alerts: StaffAlerts;
  let barrio: string;
  let otro: string;
  let postId: string;
  const users: Record<string, TestUser> = {};
  const sent: { userIds: string[]; message: PushMessage }[] = [];

  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[] = [], b = barrio) =>
    db.withCommunity(b, async (tx) => (await tx.query<R>(text, params)).rows);
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
  const slot = (who: string, startsMinutesAgo: number, hours = 8) =>
    sql(
      `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [
        barrio,
        users[who].id,
        postId,
        minutesAgo(startsMinutesAgo),
        new Date(minutesAgo(startsMinutesAgo).getTime() + hours * 3_600_000),
        users.chief.id,
      ],
    );
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const sweep = async (at?: Date) => {
    sent.length = 0;
    await alerts.sweep(at);
    await flush();
    // El barrido recorre todos los barrios; otras pruebas cargan los suyos en paralelo.
    return sent.filter((s) => s.message.tag?.startsWith('guardia-') && s.message.url?.startsWith(`/b/${barrio}/`));
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    alerts = app.get(StaffAlerts);
    const push = app.get(PushService);
    jest.spyOn(push, 'notify').mockImplementation((userIds: string[], message: PushMessage) => {
      sent.push({ userIds, message });
    });
    barrio = await createCommunity(db, { name: 'Barrio de la Guardia' });
    otro = await createCommunity(db);
    Object.assign(users, {
      admin: await createUser(db, { role: 'community_admin', communityId: barrio }),
      chief: await createUser(db, { role: 'security_chief', communityId: barrio }),
      staff: await createUser(db, { role: 'community_staff', communityId: barrio }),
      supervisor: await createUser(db, { role: 'shift_supervisor', communityId: barrio }),
      gael: await createUser(db, { role: 'guard', communityId: barrio }),
      nora: await createUser(db, { role: 'guard', communityId: barrio }),
      tito: await createUser(db, { role: 'guard', communityId: barrio }),
      chiefOtro: await createUser(db, { role: 'security_chief', communityId: otro }),
    });
    await db.query('update users set full_name = $2 where id = $1', [users.gael.id, 'Gael Guardia']);
    const gate = await createGate(db, barrio, 'Acceso principal');
    [{ id: postId }] = await sql('insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id', [
      barrio,
      gate,
      'Garita 1',
    ]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('faltas', () => {
    test('a los 10 minutos sin tomar el turno, avisa a la administración y al jefe, una sola vez', async () => {
      await slot('gael', 15);
      const first = await sweep();
      expect(first).toHaveLength(1);
      expect(first[0].userIds.sort()).toEqual([users.admin.id, users.chief.id].sort());
      expect(first[0].message).toMatchObject({
        title: 'Gael Guardia no tomó su turno',
        url: `/b/${barrio}/presentismo`,
        topic: 'guard',
      });
      expect(first[0].message.body).toMatch(/^Tenía que entrar a las \d\d:\d\d en Garita 1\.$/);
      expect(await sweep()).toEqual([]);
    });

    test('quien tomó el turno, aunque tarde, no cuenta como falta', async () => {
      await slot('nora', 40);
      await sql(
        'insert into shifts (community_id, guard_post_id, user_id, started_at) values ($1, $2, $3, $4)',
        [barrio, postId, users.nora.id, minutesAgo(20)],
      );
      expect(await sweep()).toEqual([]);
    });

    test('quien tiene franco o licencia ese día no cuenta como falta', async () => {
      const lia = await createUser(db, { role: 'guard', communityId: barrio });
      users.lia = lia;
      await slot('lia', 15);
      await sql(
        `insert into duty_leaves (community_id, user_id, kind, from_date, to_date, created_by)
         values ($1, $2, 'sick', (now() at time zone 'America/Argentina/Buenos_Aires')::date - 1,
                 (now() at time zone 'America/Argentina/Buenos_Aires')::date + 1, $3)`,
        [barrio, lia.id, users.chief.id],
      );
      expect(await sweep()).toEqual([]);
    });

    test('antes de los 10 minutos, un turno quitado o uno viejo no avisan', async () => {
      await slot('tito', 5);
      expect(await sweep()).toEqual([]);
      const [later] = await sql(
        `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by, cancelled_at, cancelled_by)
         values ($1, $2, $3, $4, $5, $6, now(), $6) returning id`,
        [barrio, users.tito.id, postId, minutesAgo(-600), minutesAgo(-900), users.chief.id],
      );
      expect(later.id).toBeTruthy();
      const [old] = await sql(
        `insert into duty_slots (community_id, user_id, guard_post_id, starts_at, ends_at, created_by)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [barrio, users.tito.id, postId, minutesAgo(60 * 30), minutesAgo(60 * 25), users.chief.id],
      );
      expect(old.id).toBeTruthy();
      expect(await sweep()).toEqual([]);
    });
  });

  describe('rondas', () => {
    let routeId: string;
    /** Las 23:00 de hoy en Argentina: las 12:00 ya pasaron y las 22:50 todavía están en ventana. */
    const lateTonight = () => {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
      return new Date(`${day}T23:00:00-03:00`);
    };

    beforeAll(async () => {
      const [checkpoint] = await sql("insert into checkpoints (community_id, name) values ($1, 'Portón') returning id", [
        barrio,
      ]);
      [{ id: routeId }] = await sql(
        `insert into patrol_routes (community_id, name, checkpoint_ids, max_minutes, times)
         values ($1, 'Perímetro', $2, 60, '{12:00,22:50}') returning id`,
        [barrio, [checkpoint.id]],
      );
    });

    test('a los 30 minutos sin ronda, avisa una vez a quien arma las rondas', async () => {
      const at = lateTonight();
      const first = (await sweep(at)).filter((s) => s.message.title.startsWith('Ronda'));
      expect(first).toHaveLength(1);
      expect(first[0].userIds.sort()).toEqual([users.admin.id, users.chief.id].sort());
      expect(first[0].message).toMatchObject({
        title: 'Ronda sin hacer: Perímetro',
        body: 'La de las 12:00 no empezó.',
        url: `/b/${barrio}/rondas`,
        topic: 'guard',
      });
      expect((await sweep(at)).filter((s) => s.message.title.startsWith('Ronda'))).toEqual([]);
      expect(routeId).toBeTruthy();
    });
  });

  describe('seguros y ART', () => {
    // El día en hora de Argentina, como lo cuenta la API: entre las 21 y las 24 no es el de UTC.
    const TODAY = "(now() at time zone 'America/Argentina/Buenos_Aires')::date";
    let lot: string;
    const insured = (s: { message: PushMessage }) => s.message.tag?.startsWith('guardia-seguro');

    beforeAll(async () => {
      [{ id: lot }] = await sql("insert into lots (community_id, code) values ($1, '5') returning id", [barrio]);
      const [work] = await sql(
        `insert into works (community_id, lot_id, description, contractor, valid_from, valid_until, weekdays,
                            time_from, time_until, created_by, created_by_name)
         values ($1, $2, 'Pileta', 'Constructora Sur', ${TODAY} - 5, ${TODAY} + 60, '{1,2,3,4,5,6,7}',
                 '00:00', '23:59', $3, 'Ada') returning id`,
        [barrio, lot, users.admin.id],
      );
      await sql(
        `insert into work_workers (community_id, work_id, full_name, document_number, insurance_until, created_by)
         values ($1, $2, 'Oscar Obrero', '30111222', ${TODAY} + 5, $3)`,
        [barrio, work.id, users.admin.id],
      );
      const [person] = await sql("insert into persons (community_id, full_name) values ($1, 'Pepa Proveedora') returning id", [
        barrio,
      ]);
      await sql(`insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'provider')`, [
        barrio,
        lot,
        person.id,
      ]);
      await sql(
        `insert into insurance_documents (community_id, person_id, valid_until, content_type, content, uploaded_by, uploaded_by_name)
         values ($1, $2, ${TODAY} - 1, 'application/pdf', '\\x25504446', $3, 'Ada')`,
        [barrio, person.id, users.admin.id],
      );
    });

    test('avisa una vez lo vencido y lo que vence en 15 días a la administración y su personal', async () => {
      const first = (await sweep()).filter(insured);
      expect(first.map((s) => s.message.title).sort()).toEqual([
        'Seguro por vencer: Oscar Obrero',
        'Seguro vencido: Pepa Proveedora',
      ]);
      for (const s of first) {
        expect(s.userIds.sort()).toEqual([users.admin.id, users.staff.id].sort());
        expect(s.message).toMatchObject({ topic: 'insurance', url: `/b/${barrio}/inicio` });
      }
      expect(first.find((s) => s.message.title.includes('Oscar'))?.message.body).toMatch(
        /^Vence el \d\d\/\d\d \(en 5 días\)\. Obra: Pileta, UF 5\.$/,
      );
      expect(first.find((s) => s.message.title.includes('Pepa'))?.message.body).toMatch(/^Venció el \d\d\/\d\d\. UF 5\.$/);
      expect((await sweep()).filter(insured)).toEqual([]);
    });
  });

  test('cada barrio avisa a los suyos', async () => {
    await sweep();
    for (const s of sent.filter((s) => s.message.url?.startsWith(`/b/${barrio}/`))) {
      expect(s.userIds).not.toContain(users.chiefOtro.id);
    }
  });
});
