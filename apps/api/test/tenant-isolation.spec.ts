import { Pool } from 'pg';
import { Database } from '../src/db/database';
import { APP_URL, appDatabase, createCommunity, createGate, createUser, ownerPool } from './helpers';

describe('aislamiento de datos por barrio', () => {
  let db: Database;
  let owner: Pool;
  let barrioA: string;
  let barrioB: string;

  beforeAll(async () => {
    db = appDatabase();
    owner = ownerPool();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    await createGate(db, barrioA, 'Acceso principal A');
    await createGate(db, barrioB, 'Acceso principal B');
  });

  afterAll(async () => {
    await db.close();
    await owner.end();
  });

  test('con un barrio en contexto solo se ven las filas de ese barrio', async () => {
    const names = await db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ name: string }>('select name from gates');
      return rows.map((r) => r.name);
    });
    expect(names).toEqual(['Acceso principal A']);
  });

  test('sin barrio en contexto no se ve ninguna fila', async () => {
    const { rows } = await db.query('select name from gates');
    expect(rows).toEqual([]);
  });

  test('no se puede insertar una fila a nombre de otro barrio', async () => {
    const insertIntoB = db.withCommunity(barrioA, (tx) =>
      tx.query('insert into gates (community_id, name) values ($1, $2)', [barrioB, 'Intruso']),
    );
    await expect(insertIntoB).rejects.toThrow(/row-level security/);
  });

  test('no se puede mover una fila propia a otro barrio', async () => {
    const move = db.withCommunity(barrioA, (tx) =>
      tx.query('update gates set community_id = $1', [barrioB]),
    );
    await expect(move).rejects.toThrow(/row-level security/);
  });

  test('el barrio en contexto no queda pegado a la conexión al terminar', async () => {
    const single = new Database(new Pool({ connectionString: APP_URL, max: 1 }));
    try {
      await single.withCommunity(barrioA, (tx) => tx.query('select 1'));
      const { rows } = await single.query('select name from gates');
      expect(rows).toEqual([]);
    } finally {
      await single.close();
    }
  });

  test('ni el dueño del esquema saltea el aislamiento', async () => {
    const { rows } = await owner.query('select name from gates');
    expect(rows).toEqual([]);
  });

  test('un error dentro de la operación deshace todos sus cambios', async () => {
    const failing = db.withCommunity(barrioA, async (tx) => {
      await tx.query('insert into gates (community_id, name) values ($1, $2)', [barrioA, 'Temporal']);
      throw new Error('falla a propósito');
    });
    await expect(failing).rejects.toThrow('falla a propósito');
    const count = await db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ n: string }>("select count(*) as n from gates where name = 'Temporal'");
      return Number(rows[0].n);
    });
    expect(count).toBe(0);
  });
});

describe('registro de auditoría', () => {
  let owner: Pool;
  beforeAll(() => {
    owner = ownerPool();
  });
  afterAll(async () => {
    await owner.end();
  });

  test('una entrada escrita no se puede modificar ni borrar, ni siquiera como dueño', async () => {
    const { rows } = await owner.query<{ id: string }>(
      "insert into audit_log (action, entity) values ('prueba', 'test') returning id",
    );
    await expect(owner.query('update audit_log set action = $1 where id = $2', ['otra', rows[0].id])).rejects.toThrow(
      /audit_log/,
    );
    await expect(owner.query('delete from audit_log where id = $1', [rows[0].id])).rejects.toThrow(/audit_log/);
  });
});

describe('integridad entre barrios', () => {
  let db: Database;
  let barrioA: string;
  let barrioB: string;

  beforeAll(async () => {
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
  });

  afterAll(async () => {
    await db.close();
  });

  const insertIn = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id);

  test('un puesto no puede colgar de un acceso de otro barrio', async () => {
    const gateOfB = await createGate(db, barrioB, 'Acceso de B');
    const attempt = insertIn(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gateOfB, 'Puesto cruzado'],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test('un vínculo no puede unir una UF de un barrio con una persona de otro', async () => {
    const lotOfA = await insertIn(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '101',
    ]);
    const personOfB = await insertIn(
      barrioB,
      'insert into persons (community_id, full_name) values ($1, $2) returning id',
      [barrioB, 'Persona de B'],
    );
    const attempt = insertIn(
      barrioA,
      "insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, 'owner') returning id",
      [barrioA, lotOfA, personOfB],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test('un vehículo no puede asociarse a una UF de otro barrio', async () => {
    const lotOfB = await insertIn(barrioB, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioB,
      '202',
    ]);
    const attempt = insertIn(
      barrioA,
      'insert into vehicles (community_id, lot_id, plate) values ($1, $2, $3) returning id',
      [barrioA, lotOfB, 'AB123CD'],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test.each([
    'lots',
    'persons',
    'lot_links',
    'vehicles',
    'pets',
    'shifts',
    'consultations',
    'movements',
    'movement_photos',
    'authorizations',
    'credentials',
    'consultation_requests',
    'logbook_entries',
    'logbook_photos',
    'announcements',
    'announcement_reads',
    'announcement_withdrawals',
    'announcement_attachments',
    'block_list_entries',
    'block_list_lifts',
    'emergencies',
    'emergency_acknowledgements',
    'emergency_closures',
    'works',
    'work_workers',
    'events',
    'event_guests',
    'devices',
    'device_reads',
    'device_commands',
    'vehicle_tags',
    'parcels',
    'parcel_handoffs',
    'amenities',
    'amenity_bookings',
    'requests',
    'request_updates',
    'request_photos',
    'request_update_photos',
    'checkpoints',
    'patrol_routes',
    'patrols',
    'patrol_scans',
    'patrol_ends',
    'duty_slots',
    'duty_leaves',
    'infractions',
    'infraction_appeals',
    'infraction_decisions',
    'infraction_photos',
    'infraction_appeal_photos',
    'polls',
    'poll_options',
    'poll_participations',
    'poll_ballots',
    'poll_closures',
    'fee_periods',
    'ledger_entries',
    'online_payment_settings',
    'payment_intents',
    'insurance_documents',
    'insurance_document_withdrawals',
    'password_help_requests',
    'person_photos',
    'face_syncs',
    'face_consents',
    'sectors',
    'sector_blocks',
    'sector_block_lifts',
    'community_logos',
    'person_documents',
    'person_notes',
    'device_read_assists',
    'payment_reports',
    'payment_report_reviews',
    'amenity_booking_reviews',
    'amenity_waitlist',
    'announcement_notices',
    'community_documents',
    'community_document_withdrawals',
    'parcel_photos',
    'parcel_handoff_signatures',
    'parcel_pickup_authorizations',
    'request_assignments',
    'staff_alerts',
  ])(
    'la tabla %s no muestra filas sin barrio en contexto, ni al dueño del esquema',
    async (table) => {
      const owner = ownerPool();
      try {
        const asApp = await db.query(`select 1 from ${table}`);
        const asOwner = await owner.query(`select 1 from ${table}`);
        expect(asApp.rows).toEqual([]);
        expect(asOwner.rows).toEqual([]);
        const { rows } = await owner.query<{ forced: boolean }>(
          'select relrowsecurity and relforcerowsecurity as forced from pg_class where relname = $1',
          [table],
        );
        expect(rows[0].forced).toBe(true);
      } finally {
        await owner.end();
      }
    },
  );

  test('el mismo DNI puede existir en dos barrios, pero no dos veces en uno', async () => {
    const sql = 'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id';
    await insertIn(barrioA, sql, [barrioA, 'Ana en A', '30111222']);
    await expect(insertIn(barrioB, sql, [barrioB, 'Ana en B', '30111222'])).resolves.toEqual(expect.any(String));
    await expect(insertIn(barrioA, sql, [barrioA, 'Ana repetida', '30111222'])).rejects.toThrow(/duplicate key/);
  });
});

describe('puesto de guardia: integridad y registros que no se tocan', () => {
  let db: Database;
  let owner: Pool;
  let barrioA: string;
  let barrioB: string;
  let guardId: string;
  let a: { postId: string; lotId: string; shiftId: string; movementId: string; consultationId: string };
  let b: { postId: string; lotId: string; shiftId: string };

  const insertIn = (communityId: string, sql: string, params: unknown[]) =>
    db.withCommunity(communityId, async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id as string);

  /** Corre como dueño del esquema con el barrio en contexto, que es lo máximo que puede intentar alguien. */
  const asOwnerIn = async (communityId: string, sql: string, params: unknown[] = []) => {
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.community_id', $1, true)", [communityId]);
      return await client.query(sql, params);
    } finally {
      await client.query('rollback').catch(() => undefined);
      client.release();
    }
  };

  const seed = async (communityId: string) => {
    const gateId = await createGate(db, communityId, 'Acceso');
    const postId = await insertIn(
      communityId,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [communityId, gateId, 'Puesto 1'],
    );
    const lotId = await insertIn(communityId, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      communityId,
      '10',
    ]);
    const shiftId = await insertIn(
      communityId,
      'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id',
      [communityId, postId, guardId],
    );
    return { postId, lotId, shiftId };
  };

  const MOVEMENT_SQL = `
    with nuevo as (select gen_random_uuid() as id)
    insert into movements (id, origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id,
                           method, category, full_name, lot_id, basis)
    select id, id, $1, 'entry', $2, $3, $4, 'manual', 'resident', 'Vecina de Prueba', $5, 'registry' from nuevo
    returning id`;

  beforeAll(async () => {
    db = appDatabase();
    owner = ownerPool();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    guardId = (await createUser(db)).id;
    const seedA = await seed(barrioA);
    b = await seed(barrioB);
    const residentId = await insertIn(
      barrioA,
      'insert into persons (community_id, full_name) values ($1, $2) returning id',
      [barrioA, 'Titular de la UF'],
    );
    const movementId = await insertIn(barrioA, MOVEMENT_SQL, [
      barrioA,
      seedA.shiftId,
      seedA.postId,
      guardId,
      seedA.lotId,
    ]);
    const consultationId = await insertIn(
      barrioA,
      `insert into consultations (community_id, lot_id, visitor_name, outcome, answered_by_person_id, answered_by_name,
                                  shift_id, guard_user_id)
       values ($1, $2, 'Visita Rechazada', 'rejected', $3, 'Titular de la UF', $4, $5) returning id`,
      [barrioA, seedA.lotId, residentId, seedA.shiftId, guardId],
    );
    await db.withCommunity(barrioA, (tx) =>
      tx.query('insert into movement_photos (movement_id, community_id, content) values ($1, $2, $3)', [
        movementId,
        barrioA,
        Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      ]),
    );
    a = { ...seedA, movementId, consultationId };
  });

  afterAll(async () => {
    await db.close();
    await owner.end();
  });

  test('un turno no puede abrirse en un puesto de otro barrio', async () => {
    const attempt = insertIn(
      barrioA,
      'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id',
      [barrioA, b.postId, (await createUser(db)).id],
    );
    await expect(attempt).rejects.toThrow(/foreign key/);
  });

  test('una misma persona no puede tener dos turnos abiertos en un barrio', async () => {
    const attempt = insertIn(
      barrioA,
      'insert into shifts (community_id, guard_post_id, user_id) values ($1, $2, $3) returning id',
      [barrioA, a.postId, guardId],
    );
    await expect(attempt).rejects.toThrow(/duplicate key/);
  });

  test('un movimiento no puede apuntar a una UF ni a un turno de otro barrio', async () => {
    await expect(insertIn(barrioA, MOVEMENT_SQL, [barrioA, a.shiftId, a.postId, guardId, b.lotId])).rejects.toThrow(
      /foreign key/,
    );
    await expect(insertIn(barrioA, MOVEMENT_SQL, [barrioA, b.shiftId, a.postId, guardId, a.lotId])).rejects.toThrow(
      /foreign key/,
    );
  });

  test.each([
    ['movements', 'update movements set full_name = $2 where id = $1'],
    ['movements', 'delete from movements where id = $1 and $2 <> $2'],
    ['consultations', "update consultations set outcome = 'approved' where id = $1 and $2 = $2"],
  ])('la API no tiene permiso para cambiar ni borrar en %s', async (table, sql) => {
    const id = table === 'consultations' ? a.consultationId : a.movementId;
    await expect(db.withCommunity(barrioA, (tx) => tx.query(sql, [id, 'Otro Nombre']))).rejects.toThrow(
      /permission denied/,
    );
  });

  test.each([
    ['movements', 'update movements set full_name = $2 where id = $1'],
    ['movements', 'delete from movements where id = $1 and $2 = $2'],
    ['consultations', "update consultations set outcome = 'approved' where id = $1 and $2 = $2"],
    ['consultations', 'delete from consultations where id = $1 and $2 = $2'],
    ['movement_photos', 'update movement_photos set content = $2::bytea where movement_id = $1'],
  ])('ni el dueño del esquema puede cambiar o borrar una fila de %s', async (table, sql) => {
    const id = table === 'consultations' ? a.consultationId : a.movementId;
    await expect(asOwnerIn(barrioA, sql, [id, 'Otro Nombre'])).rejects.toThrow(/solo agregado/);
  });

  // Una foto del puesto se borra solo pasado el plazo del barrio (test/retention.spec.ts).
  test('una foto del puesto dentro del plazo no la borra la API ni el dueño del esquema', async () => {
    const sql = 'delete from movement_photos where movement_id = $1';
    await expect(db.withCommunity(barrioA, (tx) => tx.query(sql, [a.movementId]))).rejects.toThrow(/dentro del plazo/);
    await expect(asOwnerIn(barrioA, sql, [a.movementId])).rejects.toThrow(/dentro del plazo/);
  });

  test.each(['movements', 'consultations', 'movement_photos'])('%s no se puede vaciar de un golpe', async (table) => {
    await expect(asOwnerIn(barrioA, `truncate ${table} cascade`)).rejects.toThrow(/solo agregado/);
  });

  test('un movimiento admite una sola corrección directa', async () => {
    const correction = `
      insert into movements (origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                             category, full_name, lot_id, basis, corrects_movement_id, correction_reason,
                             corrected_by_user_id)
      values ($1, $2, 'entry', $3, $4, $5, 'manual', 'resident', 'Vecina Corregida', $6, 'registry', $1,
              'Nombre mal escrito', $5)
      returning id`;
    const params = [a.movementId, barrioA, a.shiftId, a.postId, guardId, a.lotId];
    await expect(insertIn(barrioA, correction, params)).resolves.toEqual(expect.any(String));
    await expect(insertIn(barrioA, correction, params)).rejects.toThrow(/duplicate key/);
  });

  test('una corrección necesita motivo y quién la hizo', async () => {
    const attempt = insertIn(
      barrioA,
      `insert into movements (origin_id, community_id, direction, shift_id, guard_post_id, guard_user_id, method,
                              category, full_name, lot_id, basis, corrects_movement_id)
       values ($1, $2, 'entry', $3, $4, $5, 'manual', 'resident', 'Sin Motivo', $6, 'registry', $1) returning id`,
      [a.movementId, barrioA, a.shiftId, a.postId, guardId, a.lotId],
    );
    await expect(attempt).rejects.toThrow(/check constraint/);
  });
});
